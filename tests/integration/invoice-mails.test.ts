import '../helpers/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvForTests } from '../../src/env';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { updateAdministration } from '../../src/services/administration';
import { listAuditLog } from '../../src/services/audit-log';
import { getContact, updateContact } from '../../src/services/contacts';
import { type Ctx, ServiceError } from '../../src/services/context';
import { invoiceMailAvailable, listInvoiceMails, listMailTemplates, mailInvoice, previewInvoiceMail, restoreMailTemplate, saveMailTemplate } from '../../src/services/invoice-mails';
import { createCreditNoteDraft, finalizeSalesInvoice, getSalesInvoice, getSalesInvoicePdf, listSalesInvoices } from '../../src/services/sales-invoices';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { importAuditfile } from '../helpers/ledger-import';
import { mailToFolder } from '../helpers/mail';
import { tenantWithRoles } from '../helpers/members';
import { miniXaf } from '../helpers/mini-xaf';
import { switchReadOnly } from '../helpers/read-only';
import { completeSeller, draft, dutchCustomer, finalInvoice } from '../helpers/sales';
import { type Answers, certificate, mailServer, trust } from '../helpers/smtp-server';

// PLAN.md fase 22: a final invoice goes to the customer by mail, once per click, and what happened is kept.

const folder = mailToFolder();
const own = certificate();
let distrust: () => void;
let T: Awaited<ReturnType<typeof tenant>>;
let customer: string;
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ServiceError ? { code: e.code, message: e.message } : String(e)));

function set(values: Record<string, string>) {
  Object.assign(process.env, values);
  resetEnvForTests();
}
/** Sends what the screen shows. */
async function send(ctx: Ctx, invoiceId: string, over: Partial<Parameters<typeof mailInvoice>[1]> = {}) {
  const { to, subject, body, sequenceNo } = await previewInvoiceMail(ctx, invoiceId);
  return mailInvoice(ctx, { invoiceId, to, subject, body, sequenceNo, ...over });
}
async function tenant(name: string) {
  const t = await createTenant(name);
  await completeSeller(t.ctx, name);
  return { ...t, customer: (await dutchCustomer(t.ctx, { email: 'klant@example.test', attention: 'Kim' })).id };
}
/** Through a real mail server in this process instead of the folder. */
async function withServer<R>(answers: Answers, fn: (heard: () => string[], hangUp: () => void) => Promise<R>): Promise<R> {
  const server = await mailServer(own, answers);
  set({ MAIL_DIR: '', INVOICE_SMTP_URL: `smtp://x:y@localhost:${server.port}`, INVOICE_MAIL_FROM: 'Facturen <facturen@example.test>' });
  try {
    return await fn(() => server.heard.map((h) => h.line), server.hangUp);
  } finally {
    await server.close();
  }
}

beforeAll(async () => {
  distrust = trust(own);
  T = await tenant('Mail Test');
  customer = T.customer;
});
beforeEach(() => folder.on());
afterEach(() => set({ INVOICE_SMTP_URL: '', INVOICE_MAIL_FROM: '', INVOICE_MAILS_PER_DAY: '' }));
afterAll(async () => {
  distrust();
  await closePdfBrowser();
});

describe('mailing an invoice', () => {
  it('sends what the screen showed, with the stored PDF, and keeps it', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    const preview = await previewInvoiceMail(T.ctx, id);
    expect(preview).toMatchObject({ to: 'klant@example.test', fromName: 'Mail Test Eenmanszaak', replyTo: 'factuur@example.test', sequenceNo: 1, previous: null, canSaveAddress: false, settled: false });
    expect(preview.body).toBe(`Beste Kim,

In de bijlage vind je factuur ${preview.number} van 15-06-2026.

We ontvangen het bedrag van EUR 121,00 graag uiterlijk 29-06-2026 op NL91 ABNA 0417 1643 00, onder vermelding van het factuurnummer.

Met vriendelijke groet,
Mail Test Eenmanszaak`);
    expect(await send(T.ctx, id, { to: 'boekhouding@example.test', body: 'Hoi,\r\n\r\nBij deze.' })).toEqual({ status: 'sent', problem: null });

    const [mail] = await folder.to('boekhouding@example.test');
    expect(mail).toMatchObject({ subject: preview.subject, text: 'Hoi,\n\nBij deze.', replyTo: 'factuur@example.test', attachment: { filename: preview.attachment } });
    const pdf = await getSalesInvoicePdf(T.ctx, id);
    const row = (await asOwner(`select document_id, kind, status, failure from invoice_emails where sales_invoice_id = $1`, [id])).rows;
    expect(row).toEqual([{ document_id: pdf.documentId, kind: 'invoice', status: 'sent', failure: null }]);

    const shown = (await getSalesInvoice(T.ctx, id)).mails;
    expect(shown).toEqual([{ id: expect.any(String), to: 'boekhouding@example.test', subject: preview.subject, status: 'sent', problem: null, sentBy: expect.any(String), createdAt: expect.any(String) }]);
    expect((await listInvoiceMails(T.ctx, id))[0]!.body).toBe('Hoi,\n\nBij deze.');
    // The address of the contact stays what it was, and the activity log only says that there was a mail.
    expect((await getContact(T.ctx, customer)).email).toBe('klant@example.test');
    const log = (await listAuditLog(T.ctx)).items.find((i) => i.entityId === id && i.description === 'Factuur laten mailen');
    expect(log?.details).toBe(preview.number);
    expect(JSON.stringify((await asOwner(`select summary from audit_log where entity_id = $1`, [id])).rows)).not.toContain('@');
  });

  it('can be done again, with the same file, after saying what went before', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    await send(T.ctx, id);
    expect(await previewInvoiceMail(T.ctx, id)).toMatchObject({ sequenceNo: 2, previous: { to: 'klant@example.test', status: 'sent' } });
    await send(T.ctx, id);
    const rows = (await asOwner(`select distinct document_id from invoice_emails where sales_invoice_id = $1`, [id])).rows;
    expect(rows).toHaveLength(1);
    expect((await asOwner(`select 1 from documents where sales_invoice_id = $1`, [id])).rowCount).toBe(1);
  });

  it('writes a credit note and an English invoice in their own words', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    const credit = await finalizeSalesInvoice(T.ctx, { id: (await createCreditNoteDraft(T.ctx, { invoiceId: id })).id });
    const nl = await previewInvoiceMail(T.ctx, credit.id);
    expect(nl).toMatchObject({ kind: 'credit_note', subject: `Creditfactuur ${credit.number} van Mail Test Eenmanszaak`, settled: false });
    expect(nl.body).toContain('voor een bedrag van EUR 121,00');
    expect((await send(T.ctx, credit.id)).status).toBe('sent');
    // The invoice is settled by it now.
    expect((await previewInvoiceMail(T.ctx, id)).settled).toBe(true);

    await updateAdministration(T.ctx, { invoiceLanguages: ['en'] });
    const abroad = (await dutchCustomer(T.ctx, { companyName: 'Client Ltd', language: 'en' })).id;
    const en = await previewInvoiceMail(T.ctx, (await finalInvoice(T.ctx, abroad, { amountCents: 123400 })).id);
    expect(en.subject).toMatch(/^Invoice /);
    expect(en.body).toContain('Please pay the amount of EUR 1,493.14 by 29 June 2026');
  });

  it('keeps a typed address with a contact that has none, and never replaces one', async () => {
    const without = (await dutchCustomer(T.ctx, { companyName: 'Zonder adres' })).id;
    const { id } = await finalInvoice(T.ctx, without);
    expect(await previewInvoiceMail(T.ctx, id)).toMatchObject({ to: '', canSaveAddress: true });
    await send(T.ctx, id, { to: 'eenmalig@example.test' });
    expect((await getContact(T.ctx, without)).email).toBeNull();
    // Not one that did not work: the next invoice would go there too.
    await withServer({ rcpt: '550 nee' }, async () => expect((await send(T.ctx, id, { to: 'tikfout@example.test', saveAddress: true })).status).toBe('failed'));
    expect((await getContact(T.ctx, without)).email).toBeNull();
    folder.on();
    // Nor does one that a contact cannot hold stop the mail.
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await send(T.ctx, id, { to: 'r&d@example.test', saveAddress: true })).status).toBe('sent');
    expect(said.mock.calls).toEqual([['The address of an invoice mail was not kept with the contact']]);
    said.mockRestore();
    expect((await getContact(T.ctx, without)).email).toBeNull();
    await send(T.ctx, id, { to: 'nieuw@example.test', saveAddress: true });
    expect((await getContact(T.ctx, without)).email).toBe('nieuw@example.test');
    await send(T.ctx, id, { to: 'ander@example.test', saveAddress: true });
    expect((await getContact(T.ctx, without)).email).toBe('nieuw@example.test');
  });
});

describe('what is refused', () => {
  it('a draft, an imported invoice, a wrong address and a text that is not finished', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    expect(await refusal(previewInvoiceMail(T.ctx, (await draft(T.ctx, customer)).id))).toMatchObject({ code: 'validation', message: expect.stringContaining('definitief') });
    for (const to of ['', 'klant', 'a@example.test, b@example.test', 'a@example.test\r\nBcc: b@example.test']) expect(await refusal(send(T.ctx, id, { to })), to).toMatchObject({ code: 'validation', message: expect.stringContaining('e-mailadres') });
    expect(await refusal(send(T.ctx, id, { body: 'Naar {iban}.' }))).toMatchObject({ message: expect.stringContaining('{iban}') });
    expect(await refusal(send(T.ctx, id, { subject: 'a\nb' }))).toMatchObject({ message: expect.stringContaining('één regel') });
    expect((await asOwner('select 1 from invoice_emails where sales_invoice_id = $1', [id])).rowCount).toBe(0);

    const old = await createTenant('Mail Import');
    await importAuditfile(old.ctx, miniXaf({ txs: [{ date: '2025-06-01', lines: [['1300', 7500], ['8000', -7500]] }] }), 'los.xaf');
    const imported = (await listSalesInvoices(old.ctx)).items.find((i) => i.isImported)!;
    expect(await refusal(previewInvoiceMail(old.ctx, imported.id))).toMatchObject({ code: 'validation', message: expect.stringContaining('geïmporteerd') });
  });

  it('everything while the company has no address for the answers', async () => {
    const t = await tenant('Zonder antwoordadres');
    const { id } = await finalInvoice(t.ctx, t.customer);
    await updateAdministration(t.ctx, { email: null });
    expect((await previewInvoiceMail(t.ctx, id)).replyTo).toBeNull();
    expect(await refusal(send(t.ctx, id))).toMatchObject({ code: 'validation', message: expect.stringContaining('e-mailadres van je bedrijf') });
  });

  it('everything when this installation does not mail invoices', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    const typed = { invoiceId: id, to: 'klant@example.test', subject: 'x', body: 'x', sequenceNo: 1 };
    const off = { code: 'validation', message: 'Facturen mailen staat op deze installatie niet aan.' };
    set({ INVOICE_MAILS_PER_DAY: '0' });
    expect(await invoiceMailAvailable(T.ctx)).toBe(false);
    expect(await refusal(mailInvoice(T.ctx, typed))).toEqual(off);
    set({ INVOICE_MAILS_PER_DAY: '', MAIL_DIR: '' });
    expect(await refusal(mailInvoice(T.ctx, typed))).toEqual(off);
  });

  it('a mail that comes in through MCP', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    expect(await refusal(mailInvoice({ ...T.ctx, source: 'mcp' }, { invoiceId: id, to: 'klant@example.test', subject: 'x', body: 'x', sequenceNo: 1 }))).toMatchObject({ code: 'forbidden' });
  });

  it('a change in a read-only administration, which still shows what was mailed', async () => {
    const t = await tenant('Mail Alleen Lezen');
    const { id } = await finalInvoice(t.ctx, t.customer);
    await send(t.ctx, id);
    await switchReadOnly(t.administrationId, true);
    expect(await refusal(previewInvoiceMail(t.ctx, id))).toMatchObject({ code: 'forbidden' });
    expect(await refusal(mailInvoice(t.ctx, { invoiceId: id, to: 'klant@example.test', subject: 'x', body: 'x', sequenceNo: 2 }))).toMatchObject({ code: 'forbidden' });
    expect(await listInvoiceMails(t.ctx, id)).toHaveLength(1);
  });

  it('a role that may not make invoices final', async () => {
    const { people } = await tenantWithRoles('Mail Rollen');
    await completeSeller(people.owner.ctx);
    const { id } = await finalInvoice(people.owner.ctx, (await dutchCustomer(people.owner.ctx, { email: 'klant@example.test' })).id);
    expect((await send(people.bookkeeper.ctx, id)).status).toBe('sent');
    expect(await refusal(previewInvoiceMail(people.preparer.ctx, id))).toMatchObject({ code: 'forbidden' });
    expect(await listInvoiceMails(people.viewer.ctx, id)).toHaveLength(1);
  });
});

describe('one click, one mail', () => {
  it('sends once for two clicks or two tabs at the same time', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    const to = 'eenmaal@example.test';
    const results = await Promise.all(Array.from({ length: 6 }, () => refusal(mailInvoice(T.ctx, { invoiceId: id, to, subject: 'x', body: 'x', sequenceNo: 1 }))));
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(results.filter((r) => r !== null)).toEqual(Array(5).fill(expect.objectContaining({ code: 'conflict' })));
    expect(await folder.to(to)).toHaveLength(1);
  });

  it('holds back a second mail while one is on its way, and calls that one unknown after ten minutes', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    const pdf = await getSalesInvoicePdf(T.ctx, id);
    const stuck = (minutes: number, invoiceId: string, documentId: string) =>
      asOwner(`insert into invoice_emails (administration_id, sales_invoice_id, sequence_no, kind, recipient, subject, body, document_id, created_by_user_id, created_at) values ($1, $2, 1, 'invoice', 'klant@example.test', 'x', 'x', $3, $4, now() - make_interval(mins => $5))`, [T.administrationId, invoiceId, documentId, T.userId, minutes]);
    await stuck(9, id, pdf.documentId!);
    expect((await getSalesInvoice(T.ctx, id)).mails[0]).toMatchObject({ status: 'sending', problem: null });
    expect(await refusal(send(T.ctx, id))).toMatchObject({ code: 'conflict', message: expect.stringContaining('wordt al een mail') });

    const other = (await finalInvoice(T.ctx, customer)).id;
    await stuck(11, other, (await getSalesInvoicePdf(T.ctx, other)).documentId!);
    expect((await previewInvoiceMail(T.ctx, other)).previous).toMatchObject({ status: 'unknown' });
    expect((await send(T.ctx, other)).status).toBe('sent');
    expect((await listInvoiceMails(T.ctx, other)).map((m) => m.status)).toEqual(['sent', 'unknown']);
  });

  it('says that a mail failed or that nobody knows, and never tries again by itself', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    await withServer({ rcpt: '550 klant@example.test bestaat niet' }, async () => {
      expect(await send(T.ctx, id)).toEqual({ status: 'failed', problem: 'De mailserver accepteert het adres van de klant niet.' });
    });
    await withServer({ message: 'drop' }, async (heard) => {
      expect(await send(T.ctx, id)).toMatchObject({ status: 'unknown', problem: expect.stringContaining('niet bekend') });
      expect(heard().filter((l) => l === 'DATA')).toHaveLength(1);
    });
    await withServer({}, async (heard) => {
      expect((await send(T.ctx, id)).status).toBe('sent');
      expect(heard()).toContain('RCPT TO:<klant@example.test>');
    });
    expect((await listInvoiceMails(T.ctx, id)).map((m) => [m.sequenceNo, m.status])).toEqual([[3, 'sent'], [2, 'unknown'], [1, 'failed']]);
  });

  it('writes no address or text to the log when the result cannot be stored', async () => {
    const t = await tenant('Mail Zonder Uitkomst');
    const { id } = await finalInvoice(t.ctx, t.customer);
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { subject, body } = await previewInvoiceMail(t.ctx, id);
    await withServer({ message: 'silent' }, async (heard, hangUp) => {
      const sending = mailInvoice(t.ctx, { invoiceId: id, to: 'klant@example.test', subject, body, sequenceNo: 1 });
      await vi.waitFor(() => expect(heard()).toContain('.'), 10_000);
      await switchReadOnly(t.administrationId, true);
      hangUp();
      expect((await sending).status).toBe('unknown');
    });
    expect(said.mock.calls).toEqual([[expect.stringMatching(/^The result of invoice mail [0-9a-f-]{36} was not stored \(unknown\)$/)]]);
    said.mockRestore();
    expect((await listInvoiceMails(t.ctx, id))[0]!.status).toBe('sending');
  });
});

describe('the limit per day', () => {
  it('holds for mails at the same time and after a restart, and is of one administration', async () => {
    const [t, other] = [await tenant('Mail Limiet'), await tenant('Mail Limiet Ander')];
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await finalInvoice(t.ctx, t.customer)).id);
    for (const id of ids) await getSalesInvoicePdf(t.ctx, id);
    // What never reached the server does not count.
    await withServer({ auth: '535 nee' }, async () => expect((await send(t.ctx, ids[4]!)).status).toBe('failed'));
    folder.on();
    set({ INVOICE_SMTP_URL: '', INVOICE_MAIL_FROM: '', INVOICE_MAILS_PER_DAY: '2' });
    const results = await Promise.all(ids.slice(0, 4).map((id) => refusal(send(t.ctx, id))));
    expect(results.filter((r) => r === null)).toHaveLength(2);
    expect(results.filter((r) => r !== null)).toEqual(Array(2).fill({ code: 'rate_limited', message: expect.stringContaining('per 24 uur 2 facturen') }));
    // A restart reads the settings again; the count is in the database.
    resetEnvForTests();
    expect(await refusal(send(t.ctx, ids[4]!))).toMatchObject({ code: 'rate_limited' });
    expect((await send(other.ctx, (await finalInvoice(other.ctx, other.customer)).id)).status).toBe('sent');
  });
});

describe('own texts', () => {
  it('replace the standard text for that kind and language, until it is put back', async () => {
    const t = await tenant('Mail Teksten');
    const { id } = await finalInvoice(t.ctx, t.customer);
    const standard = await listMailTemplates(t.ctx);
    expect(standard.map((x) => [x.kind, x.language, x.isDefault])).toEqual([['invoice', 'nl', true], ['credit_note', 'nl', true]]);
    await saveMailTemplate(t.ctx, { kind: 'invoice', language: 'nl', subject: 'Rekening {factuurnummer}', body: 'Dag {klant},\r\n\r\n{openstaand} graag.' });
    const { number, subject, body } = await previewInvoiceMail(t.ctx, id);
    expect({ subject, body }).toEqual({ subject: `Rekening ${number}`, body: 'Dag Klant BV,\n\nEUR 121,00 graag.' });
    expect(await refusal(saveMailTemplate(t.ctx, { kind: 'invoice', language: 'nl', subject: 'x', body: '{bedrag}' }))).toEqual({ code: 'validation', message: 'Onbekend invulveld: {bedrag}.' });
    expect((await listMailTemplates(t.ctx)).filter((x) => !x.isDefault)).toHaveLength(1);

    expect(await restoreMailTemplate(t.ctx, { kind: 'invoice', language: 'nl' })).toEqual(standard[0]);
    // Typing the standard text over it is the same as putting it back.
    await saveMailTemplate(t.ctx, { kind: 'invoice', language: 'nl', subject: standard[0]!.subject, body: standard[0]!.body });
    expect((await asOwner('select 1 from invoice_email_texts where administration_id = $1', [t.administrationId])).rowCount).toBe(0);
  });
});

describe('own texts in another language', () => {
  it('are there for the languages that are on, and are kept when one is turned off', async () => {
    const t = await tenant('Mail Talen');
    const german = { kind: 'invoice', language: 'de', subject: 'Rechnung', body: 'Hallo {klant}' } as const;
    expect(await refusal(saveMailTemplate(t.ctx, german))).toMatchObject({ code: 'validation', message: expect.stringContaining('Duits staat niet aan') });
    await updateAdministration(t.ctx, { invoiceLanguages: ['de', 'fr'] });
    expect((await listMailTemplates(t.ctx)).map((x) => `${x.kind} ${x.language}`)).toEqual(['invoice nl', 'invoice de', 'invoice fr', 'credit_note nl', 'credit_note de', 'credit_note fr']);
    await saveMailTemplate(t.ctx, german);
    const { id } = await finalInvoice(t.ctx, (await dutchCustomer(t.ctx, { companyName: 'Kunde GmbH', language: 'de' })).id);
    await updateAdministration(t.ctx, { invoiceLanguages: [] });
    expect(await listMailTemplates(t.ctx)).toHaveLength(2);
    // An invoice that is there stays German, and so does its mail.
    expect(await previewInvoiceMail(t.ctx, id)).toMatchObject({ subject: 'Rechnung', body: 'Hallo Kunde GmbH' });
  });
});

describe('another administration and the database itself', () => {
  it('shows and mails nothing of somebody else', async () => {
    const b = await tenant('Mail Geheim');
    const { id } = await finalInvoice(b.ctx, b.customer);
    await send(b.ctx, id);
    await saveMailTemplate(b.ctx, { kind: 'invoice', language: 'nl', subject: 'Geheim', body: 'Geheim' });
    expect(await listInvoiceMails(T.ctx, id)).toEqual([]);
    expect(await refusal(previewInvoiceMail(T.ctx, id))).toMatchObject({ code: 'not_found' });
    expect(await refusal(mailInvoice(T.ctx, { invoiceId: id, to: 'klant@example.test', subject: 'x', body: 'x', sequenceNo: 2 }))).toMatchObject({ code: 'not_found' });
    expect(await refusal(listInvoiceMails({ ...T.ctx, administrationId: b.administrationId }, id))).toMatchObject({ code: 'forbidden' });
    expect((await listMailTemplates(T.ctx)).every((x) => x.isDefault)).toBe(true);
    const seen: number[] = [];
    expect(
      await inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => {
        for (const t of ['invoice_emails', 'invoice_email_texts']) {
          seen.push((await c.query(`select 1 from ${t} where administration_id = $1`, [b.administrationId])).rowCount!);
          seen.push((await c.query(`update ${t} set subject = 'x' where administration_id = $1`, [b.administrationId])).rowCount!);
        }
        seen.push((await c.query('delete from invoice_email_texts where administration_id = $1', [b.administrationId])).rowCount!);
      }),
    ).toBeUndefined();
    expect(seen).toEqual([0, 0, 0, 0, 0]);
    const write = await inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => void (await c.query(`insert into invoice_email_texts (administration_id, kind, language, subject, body) values ($1, 'credit_note', 'nl', 'x', 'x')`, [b.administrationId])));
    expect(write).toMatchObject({ code: '42501' });
  });

  it('never changes or deletes what was mailed', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    await send(T.ctx, id);
    const invoice = (await finalInvoice(T.ctx, customer)).id;
    const asApp = (text: string, values: unknown[]) => inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => void (await c.query(text, values)));
    for (const change of [`recipient = 'x@example.test'`, `status = 'failed', failure = 'refused'`, `status = 'sending', finished_at = null`, `body = 'x'`]) {
      expect(await asApp(`update invoice_emails set ${change} where sales_invoice_id = $1`, [id]), change).toMatchObject({ code: '23514', message: 'A mail about an invoice cannot be changed' });
    }
    expect(await asApp('delete from invoice_emails where sales_invoice_id = $1', [id])).toMatchObject({ code: '42501' });
    await expect(asOwner('delete from invoice_emails where sales_invoice_id = $1', [id])).rejects.toMatchObject({ code: '23001' });

    // Nor stores one that was not sent by the app, about another kind, or with another file.
    const insert = (kind: string, status: string, invoiceOfPdf: string) =>
      asApp(`insert into invoice_emails (administration_id, sales_invoice_id, sequence_no, kind, recipient, subject, body, status, finished_at, document_id, created_by_user_id)
             select $1, $2, 1, $3, 'x@example.test', 'x', 'x', $4, case when $4 = 'sent' then now() end, d.id, 'x' from documents d where d.sales_invoice_id = $5`, [T.administrationId, invoice, kind, status, invoiceOfPdf]);
    await getSalesInvoicePdf(T.ctx, invoice);
    expect(await insert('invoice', 'sent', invoice)).toMatchObject({ message: 'A mail about an invoice starts as sending' });
    expect(await insert('credit_note', 'sending', invoice)).toMatchObject({ message: 'A mail needs a final invoice of its kind' });
    expect(await insert('invoice', 'sending', id)).toMatchObject({ message: 'The attachment of a mail is the PDF of its invoice' });
    expect(await insert('invoice', 'sending', invoice)).toBeUndefined();
  });

  it('lets a contact change its address without touching what was mailed', async () => {
    const { id } = await finalInvoice(T.ctx, customer);
    await send(T.ctx, id);
    await updateContact(T.ctx, { id: customer, email: 'later@example.test' });
    expect((await getSalesInvoice(T.ctx, id)).mails[0]!.to).toBe('klant@example.test');
    await updateContact(T.ctx, { id: customer, email: 'klant@example.test' });
  });
});
