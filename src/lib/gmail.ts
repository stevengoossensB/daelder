import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import type { MailFolder } from '@/core/mail-settings';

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

export async function gmailFolders(login: GmailLogin): Promise<{ ok: true; folders: MailFolder[] } | { ok: false; problem: GmailProblem }> {
  const { hostname, port } = new URL(imap());
  const client = new ImapFlow({ host: hostname, port: Number(port), secure: true, auth: { user: login.email, pass: login.password }, logger: false, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS });
  // Without this a broken connection would stop the app; the calls below fail by themselves.
  client.on('error', () => undefined);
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
