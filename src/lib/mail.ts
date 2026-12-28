import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { env } from '@/env';

/**
 * Mail for signing in, recovery and invitations (PLAN.md fase 18). It needs SMTP_URL and MAIL_FROM; without them the
 * app sends nothing and only knows passkeys. Never send mail with bookkeeping data from here.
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
