import type { CollectedMail } from '@/core/collected-mail';
import { renderPdf } from './render';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A mail that is the invoice itself, printed as plain text. The HTML of the sender never comes in here. */
export async function mailTextPdf(mail: Pick<CollectedMail, 'from' | 'subject' | 'sentAt' | 'text'>): Promise<Uint8Array<ArrayBuffer>> {
  const head = [['Van', mail.from], ['Onderwerp', mail.subject], ['Verstuurd', mail.sentAt?.toLocaleDateString('nl-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric' }) ?? null]];
  const lines = head.filter(([, value]) => value).map(([name, value]) => `<p>${name}: ${escape(value!)}</p>`);
  const pdf = await renderPdf(`<!doctype html><html lang="nl"><meta charset="utf-8"><style>@page{size:A4;margin:18mm}body{font:10pt sans-serif}p{margin:0 0 2pt}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;margin-top:12pt}</style>${lines.join('')}<pre>${escape(mail.text)}</pre></html>`);
  // The moment of printing, at the same length. Without it the same mail gives the same file, so it is never stored twice.
  return new Uint8Array(Buffer.from(Buffer.from(pdf).toString('latin1').replace(/\(D:\d{14}/g, '(D:20000101000000'), 'latin1'));
}
