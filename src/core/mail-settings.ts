import { isMailAddress } from './invoice-mail';

/** The mail account of an administration (docs/beslissingen-belgie.md BE68). Also used in the browser. */

export const MAIL_PROVIDERS = ['microsoft', 'gmail'] as const;
export type MailProvider = (typeof MAIL_PROVIDERS)[number];
export const MAIL_PROVIDER_NAMES: Record<MailProvider, string> = { microsoft: 'Office 365', gmail: 'Gmail' };

/** Google shows it in four groups of four letters. Null: this is something else, such as the normal password. */
export function appPassword(typed: string): string | null {
  const letters = typed.replace(/\s+/gu, '');
  return /^[a-z]{16}$/i.test(letters) ? letters : null;
}

export interface Sender {
  /** The address the customer sees. */
  fromAddress: string;
  /** Null: the name of the company. */
  fromName: string | null;
  /** Null: the address of the company. */
  replyTo: string | null;
}

export const MAX_SENDER_NAME = 100;

export function senderErrors({ fromAddress, fromName, replyTo }: Sender): string[] {
  return [
    ...(isMailAddress(fromAddress) ? [] : ['Vul bij Afzenderadres één geldig e-mailadres in.']),
    ...(fromName !== null && (fromName.length > MAX_SENDER_NAME || /[\p{Cc}\p{Zl}\p{Zp}<>"@]/u.test(fromName)) ? [`De naam van de afzender is hooguit ${MAX_SENDER_NAME} tekens op één regel, zonder < > " en @.`] : []),
    ...(replyTo === null || isMailAddress(replyTo) ? [] : ['Vul bij Antwoordadres één geldig e-mailadres in, of laat het leeg.']),
  ];
}

export interface MailFolder {
  id: string;
  /** With the folders it is in: "Postvak IN / Facturen". */
  name: string;
}

/** Why signing in with Microsoft did not work. The code is in the address of the settings page, the sentence is not. */
export const MICROSOFT_PROBLEMS = {
  declined: 'Microsoft gaf geen toestemming. Er is niets veranderd. Vroeg Microsoft om goedkeuring van een beheerder, laat die dan eerst toestemming geven voor de app.',
  incomplete: 'Je bent aangemeld, maar Daelder kreeg niet alle toestemmingen die nodig zijn. Er is niets veranderd. Meld je opnieuw aan en sta alles toe.',
  expired: 'Deze aanmelding is verlopen, al gebruikt of hoort bij een andere administratie. Begin opnieuw.',
  app: 'Microsoft herkent de app-registratie niet. Controleer MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET en MICROSOFT_TENANT_ID op de server. Een clientgeheim verloopt na een tijd.',
  mailbox: 'Je bent aangemeld, maar dit account heeft geen e-mailadres. Kies een account met een mailbox.',
  unreachable: 'Microsoft is niet bereikbaar. Controleer de internetverbinding van de server en probeer het opnieuw.',
  failed: 'Aanmelden bij Microsoft is mislukt. Probeer het opnieuw.',
} as const;
export type MicrosoftProblem = keyof typeof MICROSOFT_PROBLEMS;
