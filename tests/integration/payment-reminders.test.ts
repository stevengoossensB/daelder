import '../helpers/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { shiftDate } from '../../src/core/vat-closing';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { updateAdministration } from '../../src/services/administration';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { type Ctx, ServiceError } from '../../src/services/context';
import { listInvoiceMails, mailInvoice, previewInvoiceMail } from '../../src/services/invoice-mails';
import { getReminderDays, listPaymentReminders, listReminderTexts, restoreReminderText, saveReminderDays, saveReminderText } from '../../src/services/payment-reminders';
import { createCreditNoteDraft, finalizeSalesInvoice, getSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from '../helpers/bank';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { mailToFolder } from '../helpers/mail';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// BE78: reminders for invoices that are not paid in time.

const folder = mailToFolder();
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ServiceError ? { code: e.code, message: e.message } : String(e)));
const ago = (n: number) => shiftDate(today(), -n);
let T: Awaited<ReturnType<typeof createTenant>>;
let customer: string;

/** Due 14 days after its date, so `late` days ago. */
const lateInvoice = async (late: number, ctx = T.ctx, contactId = customer) => {
  const inv = await finalInvoice(ctx, contactId, { invoiceDate: ago(late + 14), deliveryDate: ago(late + 14) });
  expect(inv.dueDate).toBe(ago(late));
  return inv;
};
async function remind(ctx: Ctx, invoiceId: string, over: Partial<Parameters<typeof mailInvoice>[1]> = {}) {
  const p = await previewInvoiceMail(ctx, invoiceId, { reminder: true });
  return mailInvoice(ctx, { invoiceId, to: p.to, subject: p.subject, body: p.body, sequenceNo: p.sequenceNo, reminderOpenCents: p.reminder!.openCents, ...over });
}
const item = async (id: string, ctx = T.ctx) => (await listPaymentReminders(ctx)).items.find((i) => i.invoiceId === id);
/** Days pass for the reminders of this invoice. */
const later = (id: string, n: number) =>
  asOwner(`alter table invoice_emails disable trigger user; update invoice_emails set created_at = created_at - interval '${n} days' where sales_invoice_id = '${id}'; alter table invoice_emails enable trigger user`);

beforeAll(async () => {
  T = await createTenant('Herinnering NL');
  await completeSeller(T.ctx, 'Herinnering NL');
  customer = (await dutchCustomer(T.ctx, { email: 'klant@example.test', attention: 'Kim' })).id;
});
beforeEach(() => folder.on());
afterAll(() => closePdfBrowser());

describe('which invoices', () => {
  it('only what is past its due date with something open, for the amount that is open', async () => {
    const soon = await finalInvoice(T.ctx, customer, { invoiceDate: today(), deliveryDate: today() });
    const [fresh, partly, paid, credited] = [await lateInvoice(3), await lateInvoice(10), await lateInvoice(20), await lateInvoice(30)];
    await finalizeSalesInvoice(T.ctx, { id: (await createCreditNoteDraft(T.ctx, { invoiceId: credited.id })).id });
    await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: ago(2), amountCents: 5000, name: 'Klant' }, { date: ago(1), amountCents: 12100, name: 'Klant' }, { date: ago(1), amountCents: 700, name: 'Iemand' }]) });
    const txs = (await listBankTransactions(T.ctx, { status: 'unprocessed' })).items;
    const pay = (cents: number, salesInvoiceId: string) => bookBankTransaction(T.ctx, { id: txs.find((t) => t.amountCents === cents)!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: salesInvoiceId }] } });
    await pay(5000, partly.id);
    await pay(12100, paid.id);

    const list = await listPaymentReminders(T.ctx);
    expect(list).toMatchObject({ firstDays: 7, nextDays: 14, count: 2, dueCount: 1, openCents: 7100 + 12100, bank: { until: ago(1), unprocessed: 1 } });
    expect(list.items.map((i) => [i.invoiceId, i.openCents, i.due, i.daysLate])).toEqual([[partly.id, 7100, true, 10], [fresh.id, 12100, false, 3]]);
    expect((await listPaymentReminders(T.ctx, { dueOnly: true })).items).toHaveLength(1);

    const p = await previewInvoiceMail(T.ctx, partly.id, { reminder: true });
    expect(p).toMatchObject({ to: 'klant@example.test', reminder: { number: 1, due: true, openCents: 7100, belgianConsumer: false } });
    expect(p.subject).toBe(`Herinnering: factuur ${p.number} van Herinnering NL Eenmanszaak`);
    expect(p.body).toContain('nog EUR 71,00 open');
    for (const id of [soon.id, paid.id, credited.id]) expect(await refusal(previewInvoiceMail(T.ctx, id, { reminder: true }))).toMatchObject({ code: 'validation', message: expect.stringContaining('geen herinnering nodig') });
    expect(await refusal(mailInvoice(T.ctx, { invoiceId: paid.id, to: 'klant@example.test', subject: 'x', body: 'x', sequenceNo: 1, reminderOpenCents: 12100 }))).toMatchObject({ code: 'validation' });
    expect(await folder.to('klant@example.test')).toHaveLength(0);
  });
});

describe('sending', () => {
  it('counts the reminders, shows them on the invoice and uses the text for a later one', async () => {
    const { id } = await lateInvoice(12);
    const p = await previewInvoiceMail(T.ctx, id);
    await mailInvoice(T.ctx, { invoiceId: id, to: 'eerst@example.test', subject: p.subject, body: p.body, sequenceNo: 1 });
    // The invoice itself is no reminder.
    expect(await item(id)).toMatchObject({ remindersSent: 0, nextNumber: 1, due: true });
    expect(await remind(T.ctx, id, { to: 'eerst@example.test' })).toEqual({ status: 'sent', problem: null });
    expect(await item(id)).toMatchObject({ remindersSent: 1, lastReminderOn: today(), nextNumber: 2, due: false, from: shiftDate(today(), 14) });
    expect((await getSalesInvoice(T.ctx, id)).mails.map((m) => m.reminder)).toEqual([1, undefined]);

    const again = await previewInvoiceMail(T.ctx, id, { reminder: true });
    expect(again).toMatchObject({ sequenceNo: 3, reminder: { number: 2, due: false } });
    expect(again.subject).toMatch(/^Nieuwe herinnering/);
    await later(id, 14);
    expect(await item(id)).toMatchObject({ due: true, nextNumber: 2, lastReminderOn: ago(14) });
    const mails = await folder.to('eerst@example.test');
    expect(mails).toHaveLength(2);
    expect(mails.every((m) => m.attachment)).toBe(true);
  });

  it('is held back by a payment or a second click while the screen is open', async () => {
    const { id } = await lateInvoice(9);
    const p = await previewInvoiceMail(T.ctx, id, { reminder: true });
    const typed = { invoiceId: id, to: 'wacht@example.test', subject: p.subject, body: p.body, sequenceNo: p.sequenceNo, reminderOpenCents: p.reminder!.openCents };
    await importBankFile(T.ctx, { filename: 'ing2.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: today(), amountCents: 100, name: 'Klant deel' }]) });
    const tx = (await listBankTransactions(T.ctx, { status: 'unprocessed' })).items.find((t) => t.amountCents === 100)!;
    await bookBankTransaction(T.ctx, { id: tx.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id }] } });
    expect(await refusal(mailInvoice(T.ctx, typed))).toMatchObject({ code: 'conflict', message: expect.stringContaining('openstaande bedrag') });
    const now = { ...typed, reminderOpenCents: 12000 };
    const results = await Promise.all([1, 2, 3].map(() => refusal(mailInvoice(T.ctx, now))));
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(await folder.to('wacht@example.test')).toHaveLength(1);
    expect(await refusal(mailInvoice({ ...T.ctx, source: 'mcp' }, { ...now, sequenceNo: 2 }))).toMatchObject({ code: 'forbidden' });
  });
});

describe('settings', () => {
  it('keeps the own days and texts, until the standard text is put back', async () => {
    const t = await createTenant('Herinnering Instellingen');
    expect(await getReminderDays(t.ctx)).toEqual({ firstDays: 7, nextDays: 14 });
    await saveReminderDays(t.ctx, { firstDays: 3, nextDays: 10 });
    await saveReminderDays(t.ctx, { firstDays: 4, nextDays: 10 });
    expect(await getReminderDays(t.ctx)).toEqual({ firstDays: 4, nextDays: 10 });
    expect(await refusal(saveReminderDays(t.ctx, { firstDays: 0, nextDays: 10 }))).toMatchObject({ code: 'validation' });

    const standard = await listReminderTexts(t.ctx);
    expect(standard.map((x) => [x.kind, x.language, x.isDefault])).toEqual([['first', 'nl', true], ['next', 'nl', true]]);
    expect(await saveReminderText(t.ctx, { kind: 'next', language: 'nl', subject: 'Nog eens', body: '{openstaand}' })).toMatchObject({ isDefault: false, subject: 'Nog eens' });
    expect(await refusal(saveReminderText(t.ctx, { kind: 'first', language: 'nl', subject: 'x', body: '{bedrag}' }))).toMatchObject({ message: 'Onbekend invulveld: {bedrag}.' });
    expect(await refusal(saveReminderText(t.ctx, { kind: 'first', language: 'fr', subject: 'x', body: 'x' }))).toMatchObject({ code: 'validation' });
    expect(await restoreReminderText(t.ctx, { kind: 'next', language: 'nl' })).toEqual(standard[1]);
    await updateAdministration(t.ctx, { invoiceLanguages: ['fr'] });
    expect(await listReminderTexts(t.ctx)).toHaveLength(4);
  });
});

describe('a Belgian administration', () => {
  it('asks for the payment reference and knows a consumer', async () => {
    const B = await createBelgianTenant('Herinnering BE');
    await completeBelgianSeller(B.ctx);
    const [consumer, company] = [await belgianCustomer(B.ctx, { companyName: 'Jan Voorbeeld' }), await belgianCustomer(B.ctx, { companyName: 'Zaak BV', vatId: 'BE0876543270', enterpriseNumber: '0876543270' })];
    const date = ago(60);
    const make = async (contactId: string) => (await finalInvoice(B.ctx, contactId, { invoiceDate: date, deliveryDate: date })).id;
    const p = await previewInvoiceMail(B.ctx, await make(consumer.id), { reminder: true });
    expect(p.reminder).toMatchObject({ belgianConsumer: true, number: 1 });
    expect(p.body).toContain('met de mededeling die op de factuur staat');
    expect((await previewInvoiceMail(B.ctx, await make(company.id), { reminder: true }))).toMatchObject({ reminder: { belgianConsumer: false }, eInvoice: false, needsPeppol: false });
  });
});

describe('isolation', () => {
  it('one administration sees nothing of another', async () => {
    const other = await createTenant('Herinnering Ander');
    const { id } = await lateInvoice(8);
    await saveReminderDays(T.ctx, { firstDays: 5, nextDays: 5 });
    await saveReminderText(T.ctx, { kind: 'first', language: 'nl', subject: 'Geheim', body: 'Geheim' });
    expect(await listPaymentReminders(other.ctx)).toMatchObject({ count: 0, firstDays: 7, items: [] });
    expect((await listReminderTexts(other.ctx)).every((x) => x.isDefault)).toBe(true);
    expect(await refusal(previewInvoiceMail(other.ctx, id, { reminder: true }))).toMatchObject({ code: 'not_found' });
    expect(await refusal(listPaymentReminders({ ...other.ctx, administrationId: T.administrationId }))).toMatchObject({ code: 'forbidden' });
    await inAppTransaction(other, async (c) => {
      for (const table of ['reminder_settings', 'reminder_texts']) expect((await c.query(`select * from ${table} where administration_id = $1`, [T.administrationId])).rows).toEqual([]);
    });
    expect(await listInvoiceMails(other.ctx, id)).toEqual([]);
  });
});
