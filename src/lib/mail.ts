import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import nodemailer from 'nodemailer';
import addressparser from 'nodemailer/lib/addressparser';
import MailComposer from 'nodemailer/lib/mail-composer';
import { parseConnectionUrl } from 'nodemailer/lib/shared';
import SMTPConnection from 'nodemailer/lib/smtp-connection';
import { type MailFailure, oneLine } from '@/core/invoice-mail';
import { env } from '@/env';
import { type GraphToken, sendWithGraph } from './microsoft-mail';

// The only place that sends mail. Two kinds: about an account (`sendMail`) and about an invoice (`sendInvoiceMail`).

/**
 * Mail for signing in, recovery and invitations (PLAN.md fase 18). It needs SMTP_URL and MAIL_FROM; without them the
 * app only knows passkeys. Never put bookkeeping data in it.
 */
export interface Mail {
  to: string;
  subject: string;
  /** Plain text per paragraph. Names in it go through `plainName` first. */
  paragraphs: string[];
  /** Opens a page of Daelder. Never an address that does something by itself. */
  link?: { label: string; url: string };
}

export function mailEnabled(): boolean {
  const { MAIL_DIR, SMTP_URL, MAIL_FROM } = env();
  return !!(MAIL_DIR || (SMTP_URL && MAIL_FROM));
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * A name somebody typed, for in a mail to somebody else: short, on one line, and without what a mail program turns
 * into a link. "Win nu op www.example.com" becomes "Win nu op www example com".
 */
export function plainName(name: string): string {
  const text = name
    .normalize('NFKC')
    .replace(/[\p{C}\p{Z}]+/gu, ' ')
    .replace(/[<>[\](){}@:/\\|"`*_#=?%]+/g, ' ')
    .replace(/[.\u3002\u2024](?=\S)/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...text].slice(0, 80).join('').trim() || 'onbekend';
}

export function mailText(mail: Mail): string {
  return [...mail.paragraphs, ...(mail.link ? [`${mail.link.label}:\n${mail.link.url}`] : []), 'Daelder'].join('\n\n');
}

export function mailHtml(mail: Mail): string {
  const p = (inner: string) => `<p style="margin:0 0 16px">${inner}</p>`;
  const link = mail.link ? p(`<a href="${escape(mail.link.url)}" style="color:#12305c;font-weight:600">${escape(mail.link.label)}</a>`) + p(`Werkt dat niet? Kopieer dan dit adres:<br>${escape(mail.link.url)}`) : '';
  return `<!doctype html><html lang="nl"><body style="margin:0;padding:24px;font:16px/1.5 system-ui,sans-serif;color:#1b2433">${mail.paragraphs.map((t) => p(escape(t).replace(/\n/g, '<br>'))).join('')}${link}${p('Daelder')}</body></html>`;
}

/** Sends a mail, or throws an error that says nothing about the address, the server or the content. */
export async function sendMail(mail: Mail): Promise<void> {
  const { MAIL_DIR: dir, SMTP_URL: url, MAIL_FROM: from } = env();
  const message = { to: mail.to, subject: mail.subject, text: mailText(mail), html: mailHtml(mail) };
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${Date.now()}-${randomUUID()}.json`), JSON.stringify(message, null, 2));
    return;
  }
  if (!url || !from) throw new Error('Mail is not set up');
  // Never without TLS: these mails open an account.
  const transport = nodemailer.createTransport({ url, requireTLS: true, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
  try {
    // As an object: an address in a string could be read as a list of them.
    await transport.sendMail({ ...message, from, to: { name: '', address: mail.to } });
  } catch (e) {
    const { code, responseCode } = e as { code?: string; responseCode?: number };
    throw new Error(`Mail was not sent (${[code, responseCode].filter(Boolean).join(' ') || 'unknown reason'})`);
  } finally {
    transport.close();
  }
}

/** For a mail nobody waits for: what it is about has been done already, so a failure only goes to the log. */
export function sendMailLater(mail: Mail): void {
  sendMail(mail).catch((e: unknown) => console.error(`${mail.subject}: ${e instanceof Error ? e.message : 'mail was not sent'}`));
}

// ===== Mailing an invoice (PLAN.md fase 22) =====

export interface InvoiceMailSetup {
  /** The mail server, or Office 365 (BE68). Null in development and tests: the mail goes to MAIL_DIR. */
  url: string | GraphToken | null;
  /** The address customers see. */
  from: string;
  perDay: number;
}

/** Null when this installation does not mail invoices: no mail server, or INVOICE_MAILS_PER_DAY=0. */
export function invoiceMailSetup(): InvoiceMailSetup | null {
  const { MAIL_DIR, SMTP_URL, MAIL_FROM, INVOICE_SMTP_URL, INVOICE_MAIL_FROM, INVOICE_MAILS_PER_DAY: perDay } = env();
  if (perDay === 0) return null;
  const [url, sender] = MAIL_DIR ? [null, INVOICE_MAIL_FROM ?? MAIL_FROM ?? 'daelder@example.test'] : INVOICE_SMTP_URL ? [INVOICE_SMTP_URL, INVOICE_MAIL_FROM] : [SMTP_URL, MAIL_FROM];
  const from = sender && addressparser(sender, { flatten: true })[0]?.address;
  return from && url !== undefined ? { url, from, perDay } : null;
}

/** The name of a company as the sender: on one line, and nothing that looks like an address of its own. */
export const senderName = (name: string): string => oneLine(name.replace(/[<>"@]/g, ' '));

export interface InvoiceMail {
  /** One plain address, checked by `isMailAddress`. */
  to: string;
  fromName: string;
  replyTo: string;
  subject: string;
  text: string;
  /** Not there in a test mail. */
  attachment?: { filename: string; bytes: Uint8Array };
  /** The same invoice as UBL, for a Belgian administration (BE66). */
  eInvoice?: { filename: string; xml: string };
}

export type SendResult = { status: 'sent' } | { status: 'failed' | 'unknown'; failure: MailFailure };

export interface Limits {
  connectMs: number;
  silenceMs: number;
  totalMs: number;
}

/**
 * Sends one mail to one address. Never throws: what went wrong is in the result, without words of the server, which
 * can hold an address. `failed` means that the mail certainly did not go out.
 */
export async function sendInvoiceMail(setup: InvoiceMailSetup, mail: InvoiceMail, limits: Limits = { connectMs: 10_000, silenceMs: 30_000, totalMs: 60_000 }): Promise<SendResult> {
  const from = { name: senderName(mail.fromName), address: setup.from };
  if (setup.url === null) {
    const dir = env().MAIL_DIR!;
    await mkdir(dir, { recursive: true });
    const attachment = mail.attachment && { filename: mail.attachment.filename, size: mail.attachment.bytes.length };
    await writeFile(path.join(dir, `${Date.now()}-${randomUUID()}.json`), JSON.stringify({ to: mail.to, from, replyTo: mail.replyTo, subject: mail.subject, text: mail.text, attachment, eInvoice: mail.eInvoice }, null, 2));
    return { status: 'sent' };
  }
  const attachments = [
    ...(mail.attachment ? [{ filename: mail.attachment.filename, content: Buffer.from(mail.attachment.bytes), contentType: 'application/pdf' }] : []),
    ...(mail.eInvoice ? [{ filename: mail.eInvoice.filename, content: Buffer.from(mail.eInvoice.xml, 'utf8'), contentType: 'application/xml' }] : []),
  ];
  if (typeof setup.url === 'function') return sendWithGraph(setup.url, { from, to: mail.to, replyTo: mail.replyTo, subject: mail.subject, text: mail.text, attachments }, limits);
  // Addresses as objects: in a string one could be read as a list of them.
  const message = await new MailComposer({
    from,
    to: { name: '', address: mail.to },
    replyTo: { name: '', address: mail.replyTo },
    subject: mail.subject,
    text: mail.text,
    attachments,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
    .compile()
    .build();
  return deliver(setup.url, { from: setup.from, to: mail.to }, message, limits);
}

/**
 * Over a connection of its own and not through a transport of Nodemailer, because only here is it known whether the
 * message was on its way when something went wrong.
 */
function deliver(url: string, envelope: { from: string; to: string }, message: Buffer, limits: Limits): Promise<SendResult> {
  const { auth, ...options } = parseConnectionUrl(url);
  const login = auth as { user?: string; pass?: string } | undefined;
  return new Promise((resolve) => {
    const connection = new SMTPConnection({
      ...options,
      requireTLS: true,
      ignoreTLS: false,
      // Whatever the address of the mail server says: an invoice only goes to a server with a valid certificate.
      tls: { ...options.tls, rejectUnauthorized: true },
      connectionTimeout: limits.connectMs,
      greetingTimeout: limits.connectMs,
      socketTimeout: limits.silenceMs,
      logger: false,
      debug: false,
    });
    let step: 'connect' | 'login' | 'send' = 'connect';
    let offered = false;
    const finish = (result: SendResult) => {
      clearTimeout(timer);
      if (result.status === 'sent') connection.quit();
      else connection.close();
      resolve(result);
    };
    const fail = (e: SmtpError) => {
      // An answer of the server is certain. Without one it may have accepted the message.
      if (offered && !e.responseCode) finish({ status: 'unknown', failure: 'interrupted' });
      else finish({ status: 'failed', failure: failureOf(e, step) });
    };
    const timer = setTimeout(() => fail({ code: 'ETIMEDOUT' }), limits.totalMs);
    const send = () => {
      step = 'send';
      // Only read from after the server asked for the message.
      const content = Readable.from(
        (function* () {
          offered = true;
          yield message;
        })(),
        { objectMode: false },
      );
      connection.send({ from: envelope.from, to: [envelope.to], size: message.length }, content, (e) => (e ? fail(e as SmtpError) : finish({ status: 'sent' })));
    };
    connection.on('error', fail);
    connection.connect((e) => {
      if (e) return fail(e as SmtpError);
      // Like Nodemailer itself: a server that does not ask for a login gets none.
      if (!login?.user || !connection.allowsAuth) return send();
      step = 'login';
      connection.login({ user: login.user, pass: login.pass ?? '' }, (failed) => (failed ? fail(failed as SmtpError) : send()));
    });
  });
}

interface SmtpError {
  code?: string;
  originalCode?: string;
  command?: string;
  responseCode?: number;
}

function failureOf(e: SmtpError, step: 'connect' | 'login' | 'send'): MailFailure {
  if (e.code === 'ETLS' || e.command === 'STARTTLS' || /CERT|SELF_SIGNED|UNABLE_TO|^ERR_(SSL|TLS)|EPROTO$/.test(e.originalCode ?? '')) return 'tls';
  if (e.code === 'EAUTH') return 'login';
  // Larger than the server takes: Nodemailer does not even offer it.
  if (e.code === 'EMESSAGE') return 'refused';
  if (step !== 'send' || !e.responseCode) return 'connection';
  return e.command === 'MAIL FROM' ? 'sender' : e.command === 'RCPT TO' ? 'recipient' : 'refused';
}
