import { type InvoiceLanguage, formatInvoiceAmount } from './invoice-language';
import { type InvoiceTextValues, PLACEHOLDER_NAMES, fillPlaceholders, invoiceTextValue, unknownPlaceholders } from './invoice-text';

/** Mailing a final sales document to the customer (PLAN.md fase 22). */

export const MAIL_KINDS = ['invoice', 'credit_note'] as const;
export type MailKind = (typeof MAIL_KINDS)[number];
export const MAIL_KIND_NAMES: Record<MailKind, string> = { invoice: 'Factuur', credit_note: 'Creditfactuur' };

export interface MailText {
  subject: string;
  /** Plain text. */
  body: string;
}

export const MAX_SUBJECT = 200;
export const MAX_BODY = 5000;

// ===== Texts and placeholders =====

export interface InvoiceMailValues extends InvoiceTextValues {
  totalCents: number;
  openCents: number;
  /** As on the invoice. */
  iban: string | null;
  /** As on the invoice; null when that has none (B223). */
  paymentLink: string | null;
  companyName: string;
}

const EXTRA = new Map<string, (v: InvoiceMailValues) => string | null>([
  ['totaal', (v) => formatInvoiceAmount(v.language, v.totalCents)],
  ['openstaand', (v) => formatInvoiceAmount(v.language, v.openCents)],
  ['iban', (v) => v.iban && v.iban.replace(/(.{4})(?=.)/g, '$1 ')],
  ['betaallink', (v) => v.paymentLink],
  ['bedrijfsnaam', (v) => v.companyName],
]);

/** With their braces: what an invoice text knows and the five above. */
export const MAIL_PLACEHOLDER_NAMES: readonly string[] = [...PLACEHOLDER_NAMES, ...[...EXTRA.keys()].map((name) => `{${name}}`)];

/** On one line: a line break in a name must never become a line of its own in the head of a mail. */
export const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();

export function normalizeMailText(text: MailText): MailText {
  return { subject: text.subject.trim(), body: text.body.replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim() };
}

/** Fills in the placeholders. One without a value, such as {iban} on an invoice without it, stays as typed: see `placeholdersLeft`. */
export function fillMailText(text: MailText, values: InvoiceMailValues): MailText {
  const fill = (t: string) =>
    fillPlaceholders(t, (name) => {
      const extra = EXTRA.get(name);
      return extra ? extra(values) : invoiceTextValue(name, values);
    });
  return { subject: oneLine(fill(text.subject)), body: normalizeMailText({ subject: '', body: fill(text.body) }).body };
}

export const placeholdersLeft = (text: MailText): string[] => MAIL_PLACEHOLDER_NAMES.filter((name) => text.subject.includes(name) || text.body.includes(name)).sort((a, b) => position(text, a) - position(text, b));
const position = (text: MailText, name: string) => `${text.subject}\n${text.body}`.indexOf(name);

/** What is wrong with a subject and a text, for whoever typed them. */
export function mailTextErrors({ subject, body }: MailText): string[] {
  const errors: string[] = [];
  if (!subject.trim()) errors.push('Vul een onderwerp in.');
  else if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(subject.trim())) errors.push('Het onderwerp mag maar één regel zijn.');
  if (subject.trim().length > MAX_SUBJECT) errors.push(`Het onderwerp mag niet langer zijn dan ${MAX_SUBJECT} tekens.`);
  if (!body.trim()) errors.push('Vul een tekst in.');
  if (body.length > MAX_BODY) errors.push(`De tekst mag niet langer zijn dan ${MAX_BODY} tekens.`);
  return errors;
}

/** As `mailTextErrors`, for a text of one's own: it may not have a placeholder that does not exist. */
export function mailTemplateErrors(text: MailText): string[] {
  const unknown = unknownPlaceholders([text.subject, text.body], MAIL_PLACEHOLDER_NAMES);
  return [...mailTextErrors(text), ...(unknown.length > 0 ? [`Onbekend invulveld: ${unknown.join(', ')}.`] : [])];
}

export const DEFAULT_MAIL_TEXTS: Record<MailKind, Record<InvoiceLanguage, MailText>> = {
  invoice: {
    nl: {
      subject: 'Factuur {factuurnummer} van {bedrijfsnaam}',
      body: `Beste {contactpersoon},

In de bijlage vind je factuur {factuurnummer} van {factuurdatum}.

We ontvangen het bedrag van {openstaand} graag uiterlijk {vervaldatum} op {iban}, onder vermelding van het factuurnummer.

Met vriendelijke groet,
{bedrijfsnaam}`,
    },
    en: {
      subject: 'Invoice {factuurnummer} from {bedrijfsnaam}',
      body: `Dear {contactpersoon},

Please find attached invoice {factuurnummer} dated {factuurdatum}.

Please pay the amount of {openstaand} by {vervaldatum} to {iban}, quoting the invoice number.

Kind regards,
{bedrijfsnaam}`,
    },
    de: {
      subject: 'Rechnung {factuurnummer} von {bedrijfsnaam}',
      body: `Guten Tag {contactpersoon},

anbei erhalten Sie die Rechnung {factuurnummer} vom {factuurdatum}.

Bitte überweisen Sie den Betrag von {openstaand} bis zum {vervaldatum} auf das Konto {iban} und geben Sie dabei die Rechnungsnummer an.

Mit freundlichen Grüßen
{bedrijfsnaam}`,
    },
    fr: {
      subject: 'Facture {factuurnummer} de {bedrijfsnaam}',
      body: `Bonjour {contactpersoon},

Veuillez trouver ci-joint la facture {factuurnummer} du {factuurdatum}.

Merci de régler le montant de {openstaand} au plus tard le {vervaldatum} sur le compte {iban}, en indiquant le numéro de facture.

Cordialement,
{bedrijfsnaam}`,
    },
  },
  credit_note: {
    nl: {
      subject: 'Creditfactuur {factuurnummer} van {bedrijfsnaam}',
      body: `Beste {contactpersoon},

In de bijlage vind je creditfactuur {factuurnummer} van {factuurdatum}, voor een bedrag van {totaal}.

Met vriendelijke groet,
{bedrijfsnaam}`,
    },
    en: {
      subject: 'Credit note {factuurnummer} from {bedrijfsnaam}',
      body: `Dear {contactpersoon},

Please find attached credit note {factuurnummer} dated {factuurdatum}, for an amount of {totaal}.

Kind regards,
{bedrijfsnaam}`,
    },
    de: {
      subject: 'Rechnungskorrektur {factuurnummer} von {bedrijfsnaam}',
      body: `Guten Tag {contactpersoon},

anbei erhalten Sie die Rechnungskorrektur {factuurnummer} vom {factuurdatum} über einen Betrag von {totaal}.

Mit freundlichen Grüßen
{bedrijfsnaam}`,
    },
    fr: {
      subject: 'Avoir {factuurnummer} de {bedrijfsnaam}',
      body: `Bonjour {contactpersoon},

Veuillez trouver ci-joint l’avoir {factuurnummer} du {factuurdatum}, d’un montant de {totaal}.

Cordialement,
{bedrijfsnaam}`,
    },
  },
};

/** Invented, for the explanation next to the texts. */
export const EXAMPLE_VALUES: Omit<InvoiceMailValues, 'language'> = {
  invoiceDate: '2026-01-15',
  dueDate: '2026-01-29',
  number: '2026-0042',
  customer: 'Voorbeeld BV',
  attention: 'J. Jansen',
  totalCents: 121000,
  openCents: 121000,
  iban: 'NL91ABNA0417164300',
  paymentLink: 'https://betalen.voorbeeld.nl/2026-0042',
  companyName: 'Mijn Bedrijf',
};

// ===== Address =====

/**
 * One plain address. Stricter than the standard on purpose: no names, lists, quotes or comments, so that it can never
 * be read as something else than the one address on the screen.
 */
export function isMailAddress(address: string): boolean {
  const [local = '', domain = '', ...rest] = address.split('@');
  if (rest.length > 0 || local.length > 64 || domain.length > 253) return false;
  return /^[\w!#$%&'*+/=?^`{|}~-]+(\.[\w!#$%&'*+/=?^`{|}~-]+)*$/.test(local) && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(domain);
}

// ===== Result =====

/** `sending` is stored before the mail goes out. After that it gets one of the other three, once. */
export const MAIL_STATUSES = ['sending', 'sent', 'failed', 'unknown'] as const;
export type MailStatus = (typeof MAIL_STATUSES)[number];
export const MAIL_STATUS_NAMES: Record<MailStatus, string> = { sending: 'Wordt verstuurd', sent: 'Verstuurd', failed: 'Mislukt', unknown: 'Onbekend' };

/** Why a mail did not go out, or why nobody knows. */
export const MAIL_FAILURES = ['connection', 'tls', 'login', 'sender', 'recipient', 'refused', 'interrupted'] as const;
export type MailFailure = (typeof MAIL_FAILURES)[number];
export const MAIL_FAILURE_TEXTS: Record<MailFailure, string> = {
  connection: 'De mailserver is niet bereikbaar.',
  tls: 'Er is geen beveiligde verbinding met de mailserver mogelijk.',
  login: 'De mailserver accepteert de aanmelding van de app niet.',
  sender: 'De mailserver accepteert het afzenderadres niet.',
  recipient: 'De mailserver accepteert het adres van de klant niet.',
  refused: 'De mailserver heeft de mail geweigerd.',
  interrupted: 'Het versturen werd onderbroken. Het is niet bekend of de mail is verstuurd.',
};

/** Sending takes at most a minute or so. After this the app must have stopped halfway. */
export const SENDING_MINUTES = 10;

export function shownMailStatus(status: MailStatus, createdAt: Date, now: Date): MailStatus {
  return status === 'sending' && now.getTime() - createdAt.getTime() > SENDING_MINUTES * 60_000 ? 'unknown' : status;
}
