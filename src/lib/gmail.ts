import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import type { MailFolder } from '@/core/mail-settings';
import { MAILBOX_TIMEOUT_MS, MAX_MAIL_BYTES, type Mailbox, MailboxError } from './mailbox';

/**
 * Gmail and Google Workspace for an administration, with an app password (docs/beslissingen-belgie.md BE68): SMTP to send and
 * IMAP to look in the mailbox. The servers are fixed, so nobody can point the app at another address.
 */

/** Tests put a local stand-in here. */
const smtp = () => process.env.GMAIL_SMTP_URL || 'smtps://smtp.gmail.com:465';
const imap = () => process.env.GMAIL_IMAP_URL || 'imaps://imap.gmail.com:993';
const TIMEOUT_MS = 15_000;

export interface GmailLogin {
  email: string;
  password: string;
}

/** For `sendInvoiceMail`, which never sends without TLS and a valid certificate. Holds the password. */
export function gmailSmtpUrl({ email, password }: GmailLogin): string {
  const [scheme, host] = smtp().split('://');
  return `${scheme}://${encodeURIComponent(email)}:${encodeURIComponent(password)}@${host}`;
}

export type GmailProblem = 'login' | 'unreachable';

/** Logs in and sends nothing. Null when it works. */
export async function checkGmailLogin(login: GmailLogin): Promise<GmailProblem | null> {
  const transport = nodemailer.createTransport({ url: gmailSmtpUrl(login), requireTLS: true, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS });
  try {
    await transport.verify();
    return null;
  } catch (e) {
    return (e as { code?: string }).code === 'EAUTH' ? 'login' : 'unreachable';
  } finally {
    transport.close();
  }
}

function imapClient(login: GmailLogin, socketTimeout = TIMEOUT_MS): ImapFlow {
  const { hostname, port } = new URL(imap());
  const client = new ImapFlow({ host: hostname, port: Number(port), secure: true, auth: { user: login.email, pass: login.password }, logger: false, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout });
  // Without this a broken connection would stop the app; the calls below fail by themselves.
  client.on('error', () => undefined);
  return client;
}

export async function gmailFolders(login: GmailLogin): Promise<{ ok: true; folders: MailFolder[] } | { ok: false; problem: GmailProblem }> {
  const client = imapClient(login);
  try {
    await client.connect();
    const folders = (await client.list()).filter((f) => !f.flags.has('\\Noselect')).map((f) => ({ id: f.path, name: f.pathAsListed.split(f.delimiter || '/').length > 1 ? f.path.split(f.delimiter || '/').join(' / ') : f.name }));
    return { ok: true, folders };
  } catch (e) {
    return { ok: false, problem: (e as { authenticationFailed?: boolean }).authenticationFailed ? 'login' : 'unreachable' };
  } finally {
    client.close();
  }
}

/** One folder of a Gmail account, over one connection. */
export async function gmailMailbox(login: GmailLogin, folder: string, processed: string): Promise<Mailbox> {
  const client = imapClient(login, MAILBOX_TIMEOUT_MS);
  const broken = () => new MailboxError('De verbinding met de mailserver van Google viel weg. Daelder probeert het later opnieuw.');
  try {
    await client.connect();
  } catch (e) {
    client.close();
    throw new MailboxError((e as { authenticationFailed?: boolean }).authenticationFailed ? 'Google accepteert de aanmelding niet meer. Een eigenaar koppelt het account opnieuw bij Instellingen, E-mail.' : 'De mailserver van Google is niet bereikbaar. Controleer de internetverbinding van de server.');
  }
  let validity: string;
  try {
    validity = String((await client.mailboxOpen(folder)).uidValidity);
  } catch {
    const gone = client.usable;
    client.close();
    throw gone ? new MailboxError('Daelder kan de gekozen map niet meer lezen. Een eigenaar kiest de mappen opnieuw bij Instellingen, E-mail.') : broken();
  }
  // A number only means something together with this value: a server that numbers again changes it.
  const uid = (id: string) => id.slice(id.indexOf(':') + 1);
  return {
    async list(known, max) {
      const uids = await client.search({ all: true }, { uid: true }).catch(() => false as const);
      if (!uids) throw broken();
      return uids.toSorted((a, b) => a - b).map((n) => `${validity}:${n}`).filter((id) => !known.has(id)).slice(0, max);
    },
    async raw(id) {
      try {
        const about = await client.fetchOne(uid(id), { size: true }, { uid: true });
        if (about && (about.size ?? 0) > MAX_MAIL_BYTES) return null;
        const found = about && (await client.fetchOne(uid(id), { source: true }, { uid: true }));
        if (found && found.source) return new Uint8Array(found.source);
      } catch {
        throw broken();
      }
      throw new MailboxError('Een mail was weg voordat Daelder hem kon lezen.', true);
    },
    async move(id) {
      const moved = await client.messageMove(uid(id), processed, { uid: true }).catch(() => false as const);
      if (!moved) throw client.usable ? new MailboxError('Een mail kon niet naar de map voor verwerkte mails. Kijk of die map nog bestaat.', true) : broken();
    },
    close: () => client.close(),
  };
}
