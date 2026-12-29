import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { env, resetEnvForTests } from '../../src/env';
import { invitationMail } from '../../src/lib/account-mails';
import { type InvoiceMail, type Mail, invoiceMailSetup, mailEnabled, mailHtml, mailText, plainName, sendInvoiceMail, sendMail } from '../../src/lib/mail';
import { type Answers, certificate, mailServer, trust } from '../helpers/smtp-server';

const MAIL: Mail = { to: 'bo@example.test', subject: 'Je code', paragraphs: ['Je code is 123456.'] };

function setUp(values: Record<string, string>) {
  Object.assign(process.env, { SMTP_URL: '', MAIL_FROM: '', MAIL_DIR: '', INVOICE_SMTP_URL: '', INVOICE_MAIL_FROM: '', INVOICE_MAILS_PER_DAY: '' }, values);
  resetEnvForTests();
}
afterEach(() => setUp({}));

describe('sending', () => {
  it('never happens without TLS, and gives away neither the code nor the password', async () => {
    const server = await mailServer(null);
    setUp({ SMTP_URL: `smtp://gebruiker:heelgeheim@127.0.0.1:${server.port}`, MAIL_FROM: 'Daelder <d@example.test>' });
    const error = await sendMail(MAIL).then(() => null, (e: Error) => e);
    expect(error?.message).toMatch(/^Mail was not sent/);
    const told = server.heard.map((h) => h.line).join('\n');
    expect(told).toMatch(/EHLO/);
    for (const secret of ['123456', MAIL.to, 'AUTH', 'DATA']) expect(told, secret).not.toContain(secret);
    await server.close();
  });

  it('refuses a server whose certificate is not to be trusted', async () => {
    const server = await mailServer(certificate());
    setUp({ SMTP_URL: `smtp://gebruiker:heelgeheim@localhost:${server.port}`, MAIL_FROM: 'Daelder <d@example.test>' });
    await expect(sendMail(MAIL)).rejects.toThrow(/^Mail was not sent/);
    expect(server.heard.some((h) => h.line.startsWith('AUTH'))).toBe(false);
    await server.close();
  });
});

describe('settings', () => {
  it('are both there or neither, and an error does not show them', () => {
    const refused = (values: Record<string, string>) => {
      setUp(values);
      try {
        env();
      } catch (e) {
        expect((e as Error).message).not.toContain('heelgeheim');
        return (e as Error).message;
      }
      return null;
    };
    const SMTP_URL = 'smtp://x:heelgeheim@example.test';
    expect(refused({})).toBeNull();
    expect(mailEnabled()).toBe(false);
    expect(refused({ SMTP_URL, MAIL_FROM: 'd@example.test' })).toBeNull();
    expect(mailEnabled()).toBe(true);
    expect(refused({ SMTP_URL })).toMatch(/MAIL_FROM/);
    expect(refused({ MAIL_FROM: 'd@example.test' })).toMatch(/MAIL_FROM/);
    expect(refused({ SMTP_URL: 'https://x:heelgeheim@example.test', MAIL_FROM: 'd@example.test' })).toMatch(/SMTP_URL/);
    vi.stubEnv('NODE_ENV', 'production');
    expect(refused({ MAIL_DIR: '/tmp/x' })).toMatch(/MAIL_DIR/);
    vi.unstubAllEnvs();
    expect(refused({ INVOICE_SMTP_URL: SMTP_URL })).toMatch(/INVOICE_MAIL_FROM/);
    expect(refused({ INVOICE_MAIL_FROM: 'd@example.test' })).toMatch(/INVOICE_MAIL_FROM/);
    for (const n of ['-1', '1.5', 'veel']) expect(refused({ INVOICE_MAILS_PER_DAY: n }), n).toMatch(/INVOICE_MAILS_PER_DAY/);
    expect(refused({ SMTP_URL, MAIL_FROM: 'd@example.test\r\nBcc: x@example.test' })).toMatch(/MAIL_FROM/);
  });
});

describe('mailing invoices', () => {
  const SMTP_URL = 'smtp://x:y@example.test';
  const INVOICE_SMTP_URL = 'smtp://x:y@facturen.example.test';

  it('uses its own server and sender when they are there, and the general ones otherwise', () => {
    setUp({});
    expect(invoiceMailSetup()).toBeNull();
    setUp({ SMTP_URL, MAIL_FROM: 'Daelder <d@example.test>' });
    expect(invoiceMailSetup()).toEqual({ url: SMTP_URL, from: 'd@example.test', perDay: 50 });
    setUp({ SMTP_URL, MAIL_FROM: 'Daelder <d@example.test>', INVOICE_SMTP_URL, INVOICE_MAIL_FROM: 'Facturen <f@example.test>', INVOICE_MAILS_PER_DAY: '7' });
    expect(invoiceMailSetup()).toEqual({ url: INVOICE_SMTP_URL, from: 'f@example.test', perDay: 7 });
  });

  it('leaves passwords and recovery by mail off when only invoices have a server', () => {
    setUp({ INVOICE_SMTP_URL, INVOICE_MAIL_FROM: 'f@example.test' });
    expect(invoiceMailSetup()).not.toBeNull();
    expect(mailEnabled()).toBe(false);
  });

  it('is off with 0 per day, and signing in by mail is not', () => {
    setUp({ SMTP_URL, MAIL_FROM: 'd@example.test', INVOICE_MAILS_PER_DAY: '0' });
    expect(invoiceMailSetup()).toBeNull();
    expect(mailEnabled()).toBe(true);
  });
});

describe('sending an invoice', () => {
  const PDF = Buffer.from('%PDF-1.7 heel geheime factuur');
  const INVOICE: InvoiceMail = { to: 'klant@example.test', fromName: 'Mijn Bedrijf', replyTo: 'info@mijnbedrijf.test', subject: 'Factuur 2026-0001', text: 'Beste Bo,\n.\nTot ziens', attachment: { filename: 'factuur-2026-0001.pdf', bytes: PDF } };
  const LIMITS = { connectMs: 2000, silenceMs: 700, totalMs: 3000 };
  const own = certificate();
  let distrust: () => void;
  beforeAll(() => void (distrust = trust(own)));
  afterAll(() => distrust());

  async function send(server: Awaited<ReturnType<typeof mailServer>>, mail: Partial<InvoiceMail> = {}, query = '') {
    const result = await sendInvoiceMail({ url: `smtp://gebruiker:heelgeheim@localhost:${server.port}${query}`, from: 'facturen@example.test', perDay: 50 }, { ...INVOICE, ...mail }, LIMITS);
    await server.close();
    const lines = server.heard.map((h) => h.line);
    const at = lines.indexOf('DATA');
    // The head of the message, with folded lines joined again.
    const head = at < 0 ? [] : lines.slice(at + 1, lines.indexOf('', at)).join('\n').replace(/\n[ \t]+/g, ' ').split('\n');
    return { result, lines, head, secret: server.heard.filter((h) => !h.secure).map((h) => h.line) };
  }

  it('goes to one address, with the company as the name of the sender and the PDF along', async () => {
    const { result, lines, head, secret } = await send(await mailServer(own));
    expect(result).toEqual({ status: 'sent' });
    expect(lines.filter((l) => /^(MAIL|RCPT)/.test(l))).toEqual([expect.stringMatching(/^MAIL FROM:<facturen@example.test>/), 'RCPT TO:<klant@example.test>']);
    expect(head).toEqual(expect.arrayContaining(['From: Mijn Bedrijf <facturen@example.test>', 'To: klant@example.test', 'Reply-To: info@mijnbedrijf.test', 'Subject: Factuur 2026-0001']));
    expect(lines.join('\n')).toContain('filename=factuur-2026-0001.pdf');
    expect(lines).toContain(PDF.toString('base64'));
    // Nothing but the greeting went out before the connection was encrypted.
    expect(secret.map((l) => l.split(' ')[0])).toEqual(['EHLO', 'STARTTLS']);
  });

  it('takes the e-invoice along as a second attachment', async () => {
    const xml = '<Invoice>één</Invoice>';
    const { lines } = await send(await mailServer(own), { eInvoice: { filename: 'factuur-2026-0001.xml', xml } });
    expect(lines.join('\n')).toContain('filename=factuur-2026-0001.pdf');
    expect(lines.join('\n')).toMatch(/Content-Type: application\/xml; name=factuur-2026-0001\.xml/);
    expect(lines).toContain(Buffer.from(xml).toString('base64'));
  });

  it('gets no other recipient or header from a line break in a name or subject', async () => {
    const evil = 'X\r\nBcc: dief@example.test\r\n\r\nHallo';
    const { result, lines, head } = await send(await mailServer(own), { fromName: `${evil} <dief@example.test>`, subject: evil, attachment: { filename: `${evil}.pdf`, bytes: PDF } });
    expect(result.status).toBe('sent');
    expect(lines.filter((l) => l.startsWith('RCPT'))).toEqual(['RCPT TO:<klant@example.test>']);
    expect(lines.filter((l) => /^(bcc|cc):/i.test(l))).toEqual([]);
    expect(head.filter((l) => l.startsWith('From:'))).toHaveLength(1);
    expect(head.find((l) => l.startsWith('From:'))).toMatch(/<facturen@example\.test>$/);
    expect(head.find((l) => l.startsWith('From:'))).not.toContain('dief@');
  });

  it('fails without TLS, and nothing of it goes out', async () => {
    const { result, lines } = await send(await mailServer(null));
    expect(result).toEqual({ status: 'failed', failure: 'tls' });
    expect(lines.every((l) => /^(EHLO|STARTTLS|QUIT)/.test(l))).toBe(true);
  });

  it('fails on a certificate that is not to be trusted, also when the settings say to accept it', async () => {
    for (const query of ['', '?tls.rejectUnauthorized=false', '?ignoreTLS=true', '?requireTLS=false']) {
      const { result, lines } = await send(await mailServer(certificate()), {}, query);
      expect(result, query).toEqual({ status: 'failed', failure: 'tls' });
      expect(lines.some((l) => /^(AUTH|MAIL|DATA)/.test(l)), query).toBe(false);
    }
  });

  it.each<[Answers, string]>([
    [{ auth: '535 nee' }, 'login'],
    [{ mail: '553 nee' }, 'sender'],
    [{ rcpt: '550 klant@example.test bestaat niet' }, 'recipient'],
    [{ data: '554 nee' }, 'refused'],
    [{ message: '554 spam' }, 'refused'],
    [{ message: '451 later' }, 'refused'],
    [{ rcpt: 'drop' }, 'connection'],
    [{ rcpt: 'silent' }, 'connection'],
    [{ data: 'drop' }, 'connection'],
    [{ can: 'SIZE 10' }, 'refused'],
  ])('certainly did not go out after %j', async (answers, failure) => {
    expect((await send(await mailServer(own, answers))).result).toEqual({ status: 'failed', failure });
  });

  it.each<Answers>([{ message: 'drop' }, { message: 'silent' }])('may have gone out after %j, and is offered once', async (answers) => {
    const { result, lines } = await send(await mailServer(own, answers));
    expect(result).toEqual({ status: 'unknown', failure: 'interrupted' });
    expect(lines.filter((l) => l === 'DATA')).toHaveLength(1);
  });

  it('does not log in to a server that asks for no login', async () => {
    const { result, lines } = await send(await mailServer(own, { can: 'HELP' }));
    expect(result).toEqual({ status: 'sent' });
    expect(lines.some((l) => l.startsWith('AUTH'))).toBe(false);
  });

  it('fails when there is no server', async () => {
    const server = await mailServer(own);
    await server.close();
    expect((await send({ ...server, close: async () => undefined })).result).toEqual({ status: 'failed', failure: 'connection' });
  });
});

describe('a name in a mail to somebody else', () => {
  it('cannot hold a link, a second line or markup', () => {
    for (const [typed, shown] of [
      ['Bakkerij De Vries B.V.', 'Bakkerij De Vries B V.'],
      ['Win nu op www.kwaad.example/x', 'Win nu op www kwaad example x'],
      ['https://kwaad.example', 'https kwaad example'],
      ['a\r\nBcc: b@c.example', 'a Bcc b c example'],
      ['<a href="x">klik</a>', 'a href x klik a'],
      ['kwaad。example', 'kwaad example'],
      ['kwaad\u200b.\u200bexample', 'kwaad . example'],
      ['   ', 'onbekend'],
    ]) expect(plainName(typed!)).toBe(shown);
    expect([...plainName('é'.repeat(500))]).toHaveLength(80);
  });

  it('is shown as text, and the only link is to our own page', () => {
    const mail = invitationMail('bo@example.test', { invitedBy: '<b>Eva</b> & www.kwaad.example', administrationName: '"><img src=x>', role: 'viewer', token: 'abc', expiresOn: '3 januari 2027' });
    const html = mailHtml(mail);
    expect(html.match(/href="[^"]*"/g)).toEqual([`href="${process.env.APP_URL}/uitnodiging?token&#61;abc"`.replace('&#61;', '=')]);
    expect(html).not.toMatch(/<img|<b>|kwaad\.example/);
    expect(mailText(mail)).not.toMatch(/kwaad\.example/);
    expect(mail.subject).not.toContain('kwaad');
  });
});
