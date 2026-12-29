import '../../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseUbl } from '../../../src/core/belgium/ubl';
import { closePdfBrowser } from '../../../src/lib/pdf/render';
import { updateAdministration } from '../../../src/services/administration';
import { listInvoiceMails, listMailTemplates, mailInvoice, previewInvoiceMail, restoreMailTemplate, saveMailTemplate } from '../../../src/services/invoice-mails';
import { createCreditNoteDraft, finalizeSalesInvoice } from '../../../src/services/sales-invoices';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { asOwner } from '../../helpers/db';
import { mailToFolder } from '../../helpers/mail';
import { finalInvoice } from '../../helpers/sales';

// docs/beslissingen-belgie.md BE64 and BE66: mailing an invoice of a Belgian administration.

const folder = mailToFolder();
let T: Awaited<ReturnType<typeof createBelgianTenant>>;
beforeAll(async () => {
  folder.on();
  T = await createBelgianTenant('Mail België');
  await completeBelgianSeller(T.ctx, 'Mail België');
});
afterAll(closePdfBrowser);

describe('mailing a Belgian invoice', () => {
  it('asks for the communication, and says that Peppol is needed only between Belgian VAT payers', async () => {
    const vatPayer = await belgianCustomer(T.ctx, { companyName: 'Met btw', vatId: 'BE0876543270', email: 'klant@example.test' });
    const invoice = await finalInvoice(T.ctx, vatPayer.id);
    const preview = await previewInvoiceMail(T.ctx, invoice.id);
    expect(preview.needsPeppol).toBe(true);
    expect(preview.body).toContain('met de mededeling die op de factuur staat');
    const { to, subject, body, sequenceNo } = preview;
    expect(await mailInvoice(T.ctx, { invoiceId: invoice.id, to, subject, body, sequenceNo })).toEqual({ status: 'sent', problem: null });
    expect((await folder.to('klant@example.test'))[0]).toMatchObject({ attachment: { filename: `factuur-${invoice.number}.pdf` } });
    expect(preview.eInvoice).toBe(true);
    const { eInvoice } = (await folder.to('klant@example.test'))[0]!;
    expect(eInvoice!.filename).toBe(`factuur-${invoice.number}.xml`);
    expect(parseUbl(new TextEncoder().encode(eInvoice!.xml))).toMatchObject({ invoice: { invoiceNumber: invoice.number, totalCents: invoice.totalCents }, pdf: { filename: `factuur-${invoice.number}.pdf` } });
    expect(await listInvoiceMails(T.ctx, invoice.id)).toMatchObject([{ status: 'sent', eInvoice: true }]);

    const person = await belgianCustomer(T.ctx, { companyName: 'Zonder btw' });
    const toPerson = await finalInvoice(T.ctx, person.id);
    const plain = await previewInvoiceMail(T.ctx, toPerson.id);
    expect(plain).toMatchObject({ needsPeppol: false, eInvoice: false });
    await mailInvoice(T.ctx, { invoiceId: toPerson.id, to: 'jan@example.test', subject: plain.subject, body: plain.body, sequenceNo: 1 });
    expect((await folder.to('jan@example.test'))[0]).not.toHaveProperty('eInvoice');
    expect((await listInvoiceMails(T.ctx, toPerson.id))[0]).not.toHaveProperty('eInvoice');

    const credit = await finalizeSalesInvoice(T.ctx, { id: (await createCreditNoteDraft(T.ctx, { invoiceId: invoice.id })).id });
    expect(await previewInvoiceMail(T.ctx, credit.id)).toMatchObject({ subject: `Creditnota ${credit.number} van Mail België Eenmanszaak`, attachment: `creditnota-${credit.number}.pdf` });
  });

  it('keeps its own standard text, and does not store it', async () => {
    await updateAdministration(T.ctx, { invoiceLanguages: ['fr'] });
    const texts = await listMailTemplates(T.ctx);
    expect(texts.find((t) => t.kind === 'credit_note' && t.language === 'fr')).toMatchObject({ isDefault: true, subject: 'Note de crédit {factuurnummer} de {bedrijfsnaam}' });
    const stored = async () => (await asOwner('select 1 from invoice_email_texts where administration_id = $1', [T.ctx.administrationId])).rowCount;
    const own = await saveMailTemplate(T.ctx, { kind: 'invoice', language: 'nl', subject: 'Eigen', body: 'Tekst' });
    expect([own.isDefault, await stored()]).toEqual([false, 1]);
    const back = await restoreMailTemplate(T.ctx, { kind: 'invoice', language: 'nl' });
    expect([back.isDefault, await stored()]).toEqual([true, 0]);
    expect(back.body).toContain('met de mededeling');
  });
});
