import { describe, expect, it } from 'vitest';
import { type MailPart, mailFiles, readMail, textIsInvoice } from './collected-mail';

const bytes = (s: string) => new TextEncoder().encode(s);
const pdf = (filename: string, extra = ''): MailPart => ({ filename, bytes: bytes(`%PDF-1.4 ${filename} ${extra}`), inline: false });
const xml = (filename: string): MailPart => ({ filename, bytes: bytes(`<?xml version="1.0"?><Invoice name="${filename}"/>`), inline: false });
const photo = (filename: string, size = 20_000, inline = false): MailPart => {
  const b = new Uint8Array(size);
  b.set([0xff, 0xd8, 0xff]);
  return { filename, bytes: b, inline };
};
const other = (filename: string): MailPart => ({ filename, bytes: bytes('something else entirely'), inline: false });
const names = (parts: MailPart[]) => {
  const { files, instead, left } = mailFiles(parts);
  return { files: files.map((f) => f.filename), instead: instead.map((f) => f.filename), left };
};

describe('mailFiles', () => {
  it.each<[string, MailPart[], { files: string[]; instead: string[]; left: string[] }]>([
    ['one pdf', [pdf('a.pdf')], { files: ['a.pdf'], instead: [], left: [] }],
    ['an e-invoice before its pdf, also with another name', [pdf('Factuur.pdf'), xml('ubl.xml')], { files: ['ubl.xml'], instead: ['Factuur.pdf'], left: [] }],
    ['two invoices as pdf and one of them also as e-invoice', [pdf('A.pdf'), xml('a.xml'), pdf('b.pdf')], { files: ['a.xml', 'b.pdf'], instead: ['A.pdf'], left: [] }],
    ['two e-invoices with their pdf', [xml('1.xml'), xml('2.xml'), pdf('1.pdf'), pdf('2.pdf')], { files: ['1.xml', '2.xml'], instead: ['1.pdf', '2.pdf'], left: [] }],
    ['a photo of a receipt', [photo('bon.jpg')], { files: ['bon.jpg'], instead: [], left: [] }],
    ['a photo next to a pdf', [photo('banner.jpg'), pdf('a.pdf')], { files: ['a.pdf'], instead: [], left: ['banner.jpg'] }],
    ['logos in the signature', [photo('logo.jpg', 20_000, true), photo('icoon.jpg', 900)], { files: [], instead: [], left: [] }],
    ['a file nobody can read', [other('a.docx'), pdf('a.pdf')], { files: ['a.pdf'], instead: [], left: ['a.docx'] }],
    ['a pdf that calls itself something else', [{ ...pdf('a.pdf'), filename: 'a.exe' }], { files: ['a.exe'], instead: [], left: [] }],
    ['something else that calls itself a pdf', [other('a.pdf')], { files: [], instead: [], left: ['a.pdf'] }],
  ])('%s', (_, parts, expected) => expect(names(parts)).toEqual(expected));

  it('takes at most twenty files and names the others', () => {
    const { files, left } = names(Array.from({ length: 22 }, (_, i) => pdf(`${i}.pdf`)));
    expect(files).toHaveLength(20);
    expect(left).toEqual(['20.pdf', '21.pdf']);
  });
});

describe('textIsInvoice', () => {
  it.each([
    ['Uw factuur', 'Te betalen: € 12,50', true],
    ['Your receipt', 'Total EUR 9.99', true],
    [null, 'Votre facture de 20,00 €', true],
    ['Verkoopfactuur 12', 'Totaal 12,00 EUR', true],
    ['Aanbieding', 'Nu voor € 12,50', false],
    ['Uw factuur staat klaar', 'Log in om hem te bekijken.', false],
    ['Manufactuur', 'Vanaf € 5', false],
  ])('%s / %s', (subject, text, expected) => expect(textIsInvoice({ subject, text })).toBe(expected));
});

const mail = (headers: string[], body: string) => bytes([...headers, 'MIME-Version: 1.0', '', body].join('\r\n'));
const attachment = (name: string, content: string, type = 'application/pdf') => [`Content-Type: ${type}; name="${name}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${name}"`, '', btoa(content)].join('\r\n');
const mixed = (...parts: string[]) => `${parts.map((p) => `--b1\r\n${p}\r\n`).join('')}--b1--`;
const HEAD = ['From: =?UTF-8?Q?Caf=C3=A9_Zon?= <info@example.test>', 'Subject: Factuur', 'Message-ID: <1@example.test>', 'Date: Tue, 29 Dec 2026 10:00:00 +0100', 'Content-Type: multipart/mixed; boundary=b1'];

describe('readMail', () => {
  it('reads the headers, the text and the attachments', async () => {
    const m = await readMail(mail(HEAD, mixed('Content-Type: text/plain\r\n\r\nHallo', attachment('a.pdf', '%PDF-1.4 inhoud'))));
    expect(m).toMatchObject({ messageId: '<1@example.test>', from: 'Café Zon <info@example.test>', subject: 'Factuur', sentAt: new Date('2026-12-29T09:00:00Z'), text: 'Hallo' });
    expect(m.parts.map((p) => [p.filename, new TextDecoder().decode(p.bytes), p.inline])).toEqual([['a.pdf', '%PDF-1.4 inhoud', false]]);
  });

  it('looks into a mail that was forwarded as an attachment', async () => {
    const inner = new TextDecoder().decode(mail(HEAD, mixed(attachment('binnen.pdf', '%PDF-1.4 binnen')))).replaceAll('b1', 'b2');
    const m = await readMail(mail(HEAD, mixed('Content-Type: text/plain\r\n\r\nZie bijlage', `Content-Type: message/rfc822\r\nContent-Disposition: attachment\r\n\r\n${inner}`)));
    expect(m.parts.map((p) => p.filename)).toEqual(['binnen.pdf']);
  });

  it('gives only text of an HTML mail, and marks images inside it', async () => {
    const html = '<style>p{}</style><p>Factuur</p><script>alert(1)</script><p>Totaal &euro; 12,50</p><img src="cid:logo">';
    const related = `Content-Type: multipart/related; boundary=r1\r\n\r\n--r1\r\nContent-Type: text/html\r\n\r\n${html}\r\n--r1\r\nContent-Type: image/png\r\nContent-ID: <logo>\r\nContent-Transfer-Encoding: base64\r\n\r\nAAAA\r\n--r1--`;
    const m = await readMail(mail(HEAD, mixed(related)));
    expect(m.text).toBe('Factuur\nTotaal € 12,50');
    expect(textIsInvoice(m)).toBe(true);
    expect(m.parts.map((p) => p.inline)).toEqual([true]);
  });

  it('keeps going with a mail that is not well-formed', async () => {
    expect(await readMail(bytes('geen kopregels'))).toMatchObject({ messageId: null, from: null, sentAt: null, parts: [] });
    expect(await readMail(mail(['Subject: a\tb\u202e', 'Date: gisteren'], ''))).toMatchObject({ subject: 'a b', sentAt: null });
  });
});
