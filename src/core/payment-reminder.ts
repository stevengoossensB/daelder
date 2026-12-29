import { paymentWords } from './belgium/invoice-mail';
import { type BookkeepingCountry } from './countries';
import { type InvoiceLanguage } from './invoice-language';
import { type MailText } from './invoice-mail';
import { shiftDate } from './vat-closing';

/**
 * Reminders for invoices that are not paid in time (docs/beslissingen-belgie.md BE78), for both countries. A reminder
 * asks for the open amount and nothing else: no costs and no interest. When and whether it goes out is up to the user.
 */

export const REMINDER_KINDS = ['first', 'next'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];
export const REMINDER_KIND_NAMES: Record<ReminderKind, string> = { first: 'Eerste herinnering', next: 'Volgende herinneringen' };
export const reminderKind = (number: number): ReminderKind => (number === 1 ? 'first' : 'next');

export interface ReminderDays {
  /** After the due date. */
  firstDays: number;
  /** After the reminder before. */
  nextDays: number;
}
/** Fourteen days is also what a Belgian consumer gets at least after a first reminder. */
export const DEFAULT_REMINDER_DAYS: ReminderDays = { firstDays: 7, nextDays: 14 };
export const MAX_REMINDER_DAYS = 365;

export interface RemindableInvoice {
  kind: string;
  status: string;
  dueDate: string | null;
  /** What is still open after payments and credit notes. */
  openCents: number;
  /** How many reminders went out, or may have. */
  reminders: number;
  /** The day of the last one. */
  lastReminderOn: string | null;
}

export interface ReminderState {
  /** The days of the settings are over. */
  due: boolean;
  /** The first day on which it is due. */
  from: string;
  /** 1 for the first reminder. */
  number: number;
  daysLate: number;
}

/** Whether this invoice can get a reminder, and from which day; null when there is nothing to ask for. */
export function reminderState(i: RemindableInvoice, days: ReminderDays, today: string): ReminderState | null {
  if (i.kind !== 'invoice' || i.status !== 'final' || i.openCents <= 0 || i.dueDate === null || i.dueDate >= today) return null;
  const from = i.lastReminderOn === null ? shiftDate(i.dueDate, days.firstDays) : shiftDate(i.lastReminderOn, days.nextDays);
  return { due: today >= from, from, number: i.reminders + 1, daysLate: Math.round((Date.parse(today) - Date.parse(i.dueDate)) / 86_400_000) };
}

const TEXTS: Record<ReminderKind, Record<InvoiceLanguage, MailText>> = {
  first: {
    nl: {
      subject: 'Herinnering: factuur {factuurnummer} van {bedrijfsnaam}',
      body: `Beste {contactpersoon},

Op factuur {factuurnummer} van {factuurdatum} staat nog {openstaand} open. De factuur moest op {vervaldatum} betaald zijn. Misschien is dat aan je aandacht ontsnapt.

Wil je het bedrag binnen 14 dagen betalen op {iban}, onder vermelding van het factuurnummer? De factuur zit in de bijlage.

Heb je intussen al betaald, dan hoef je niets te doen.

Met vriendelijke groet,
{bedrijfsnaam}`,
    },
    en: {
      subject: 'Reminder: invoice {factuurnummer} from {bedrijfsnaam}',
      body: `Dear {contactpersoon},

An amount of {openstaand} is still open on invoice {factuurnummer} dated {factuurdatum}. It was due on {vervaldatum}. Perhaps it slipped your attention.

Please pay this amount within 14 days to {iban}, quoting the invoice number. The invoice is attached.

If you have paid in the meantime, you do not need to do anything.

Kind regards,
{bedrijfsnaam}`,
    },
    de: {
      subject: 'Zahlungserinnerung: Rechnung {factuurnummer} von {bedrijfsnaam}',
      body: `Guten Tag {contactpersoon},

auf der Rechnung {factuurnummer} vom {factuurdatum} sind noch {openstaand} offen. Sie war am {vervaldatum} fällig. Vielleicht ist sie Ihrer Aufmerksamkeit entgangen.

Bitte überweisen Sie den Betrag innerhalb von 14 Tagen auf das Konto {iban} und geben Sie dabei die Rechnungsnummer an. Die Rechnung finden Sie im Anhang.

Falls Sie inzwischen bezahlt haben, brauchen Sie nichts zu tun.

Mit freundlichen Grüßen
{bedrijfsnaam}`,
    },
    fr: {
      subject: 'Rappel : facture {factuurnummer} de {bedrijfsnaam}',
      body: `Bonjour {contactpersoon},

Un montant de {openstaand} reste à payer sur la facture {factuurnummer} du {factuurdatum}. Elle était à payer pour le {vervaldatum}. Elle a peut-être échappé à votre attention.

Merci de régler ce montant dans les 14 jours sur le compte {iban}, en indiquant le numéro de facture. Vous trouverez la facture en pièce jointe.

Si vous avez payé entre-temps, vous n’avez rien à faire.

Cordialement,
{bedrijfsnaam}`,
    },
  },
  next: {
    nl: {
      subject: 'Nieuwe herinnering: factuur {factuurnummer} van {bedrijfsnaam}',
      body: `Beste {contactpersoon},

We stuurden je al een herinnering voor factuur {factuurnummer} van {factuurdatum}. Er staat nog altijd {openstaand} open, en de vervaldatum was {vervaldatum}.

Wil je dit bedrag nu betalen op {iban}, onder vermelding van het factuurnummer? De factuur zit in de bijlage.

Klopt er iets niet aan de factuur of lukt betalen niet, laat het ons dan weten. Heb je intussen al betaald, dan hoef je niets te doen.

Met vriendelijke groet,
{bedrijfsnaam}`,
    },
    en: {
      subject: 'New reminder: invoice {factuurnummer} from {bedrijfsnaam}',
      body: `Dear {contactpersoon},

We already sent you a reminder about invoice {factuurnummer} dated {factuurdatum}. An amount of {openstaand} is still open, and it was due on {vervaldatum}.

Please pay this amount now to {iban}, quoting the invoice number. The invoice is attached.

If something is wrong with the invoice or you are unable to pay, please let us know. If you have paid in the meantime, you do not need to do anything.

Kind regards,
{bedrijfsnaam}`,
    },
    de: {
      subject: 'Erneute Zahlungserinnerung: Rechnung {factuurnummer} von {bedrijfsnaam}',
      body: `Guten Tag {contactpersoon},

wir haben Sie bereits an die Rechnung {factuurnummer} vom {factuurdatum} erinnert. Es sind noch immer {openstaand} offen, fällig war der Betrag am {vervaldatum}.

Bitte überweisen Sie den Betrag jetzt auf das Konto {iban} und geben Sie dabei die Rechnungsnummer an. Die Rechnung finden Sie im Anhang.

Falls mit der Rechnung etwas nicht stimmt oder Sie nicht zahlen können, sagen Sie uns bitte Bescheid. Falls Sie inzwischen bezahlt haben, brauchen Sie nichts zu tun.

Mit freundlichen Grüßen
{bedrijfsnaam}`,
    },
    fr: {
      subject: 'Nouveau rappel : facture {factuurnummer} de {bedrijfsnaam}',
      body: `Bonjour {contactpersoon},

Nous vous avons déjà envoyé un rappel pour la facture {factuurnummer} du {factuurdatum}. Un montant de {openstaand} reste à payer, et l’échéance était le {vervaldatum}.

Merci de régler ce montant maintenant sur le compte {iban}, en indiquant le numéro de facture. Vous trouverez la facture en pièce jointe.

Si la facture contient une erreur ou si vous ne pouvez pas payer, dites-le-nous. Si vous avez payé entre-temps, vous n’avez rien à faire.

Cordialement,
{bedrijfsnaam}`,
    },
  },
};

export function defaultReminderText(country: BookkeepingCountry, kind: ReminderKind, language: InvoiceLanguage): MailText {
  const text = TEXTS[kind][language];
  return { subject: text.subject, body: paymentWords(country, language, text.body) };
}

/** What to know before a reminder to a Belgian private customer (BE78). */
export const BELGIAN_CONSUMER_NOTE =
  'Deze klant is een consument. Wil je later kosten of interest vragen, dan gelden voor de eerste herinnering vaste regels: ze is gratis, geeft minstens 14 dagen vanaf de dag na de mail, en noemt het openstaande bedrag, het bedrag van de schadevergoeding, je naam en ondernemingsnummer, wat er is geleverd en de vervaldatum. De standaardtekst vraagt geen kosten en noemt dus niet alles. Pas hem aan als je dat nodig hebt.';
