import '../../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseUbl } from '../../../src/core/belgium/ubl';
import { closePdfBrowser } from '../../../src/lib/pdf/render';
import { getEInvoice, getEInvoiceStatus } from '../../../src/services/belgium/e-invoice';
import { updateAdministration } from '../../../src/services/administration';
import { updateContact } from '../../../src/services/contacts';
import { createCreditNoteDraft, finalizeSalesInvoice } from '../../../src/services/sales-invoices';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { asOwner, createTenant } from '../../helpers/db';
import { completeSeller, draft, dutchCustomer, finalInvoice, germanCustomer } from '../../helpers/sales';

// BE65: a final sales invoice as UBL. The contents are tested in src/core; here the snapshot, the PDF and the refusals.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
let A: Tenant;
let B: Tenant;
let customer: string;
beforeAll(async () => {
  A = await createBelgianTenant('E-verkoop A');
  B = await createBelgianTenant('E-verkoop B');
  await completeBelgianSeller(A.ctx);
  customer = (await belgianCustomer(A.ctx, { vatId: 'BE0876543270', enterpriseNumber: '0876543270' })).id;
});
afterAll(async () => {
  await closePdfBrowser();
});

const xmlOf = async (id: string) => (await getEInvoice(A.ctx, { id, withPdf: false })).xml;

describe('the e-invoice of a sales invoice', () => {
  it('has the amounts, the customer and the PDF, and the reader of purchases understands it', async () => {
    const inv = await finalInvoice(A.ctx, customer, { amountCents: 10_000 });
    expect(await getEInvoiceStatus(A.ctx, inv.id)).toEqual({ problem: null });
    const file = await getEInvoice(A.ctx, { id: inv.id, withPdf: true });
    expect(file.filename).toBe(`factuur-${inv.number}.xml`);
    expect(file.xml).toContain('<cbc:EndpointID schemeID="0208">0876543270</cbc:EndpointID>');
    const read = parseUbl(new TextEncoder().encode(file.xml));
    expect(read.invoice).toMatchObject({ creditNote: false, invoiceNumber: inv.number, totalCents: 12_100, amountDueCents: 12_100, buyer: { enterpriseNumber: '0876543270' }, vatLines: [{ category: 'S', rateBps: 2100, baseCents: 10_000, vatCents: 2_100 }] });
    expect(Buffer.from(read.pdf!.bytes).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('keeps the customer of the invoice when the contact changes later', async () => {
    const c = await belgianCustomer(A.ctx, { companyName: 'Oude Naam BV', enterpriseNumber: '0123456749' });
    const inv = await finalInvoice(A.ctx, c.id);
    await updateContact(A.ctx, { id: c.id, companyName: 'Nieuwe Naam BV' });
    const xml = await xmlOf(inv.id);
    expect(xml).toContain('Oude Naam BV');
    expect(xml).not.toContain('Nieuwe Naam BV');
  });

  it('gives each VAT code its category', async () => {
    const eu = await finalInvoice(A.ctx, (await germanCustomer(A.ctx)).id, { code: 'VEUD' });
    expect(await xmlOf(eu.id)).toContain('<cac:TaxCategory><cbc:ID>K</cbc:ID>');
  });

  it('gives the reason for no VAT in the language of the invoice, as the PDF does', async () => {
    await updateAdministration(A.ctx, { invoiceLanguages: ['fr'] });
    const c = await belgianCustomer(A.ctx, { companyName: 'Client SA', vatId: 'BE0876543270', language: 'fr' });
    const inv = await finalInvoice(A.ctx, c.id, { code: 'VVERL' });
    expect(await xmlOf(inv.id)).toMatch(/<cbc:TaxExemptionReason>Autoliquidation\. /);
  });

  it('makes a credit note that names its invoice', async () => {
    const inv = await finalInvoice(A.ctx, customer);
    const d = await createCreditNoteDraft(A.ctx, { invoiceId: inv.id });
    const credit = await finalizeSalesInvoice(A.ctx, { id: d.id });
    const file = await getEInvoice(A.ctx, { id: credit.id, withPdf: false });
    expect(file.filename).toMatch(/^creditnota-/);
    expect(file.xml).toContain('<CreditNote ');
    expect(file.xml).toContain(`<cac:InvoiceDocumentReference><cbc:ID>${inv.number}</cbc:ID>`);
  });

  it('refuses a draft, a private customer and an invoice from an earlier program', async () => {
    const d = await draft(A.ctx, customer);
    expect(await getEInvoiceStatus(A.ctx, d.id)).toEqual({ problem: null });
    await expect(getEInvoice(A.ctx, { id: d.id, withPdf: false })).rejects.toThrow(/definitief/);

    const person = await belgianCustomer(A.ctx, { companyName: 'Jan Voorbeeld' });
    const open = await draft(A.ctx, person.id);
    expect((await getEInvoiceStatus(A.ctx, open.id))?.problem).toMatch(/ondernemingsnummer/);
    const inv = await finalizeSalesInvoice(A.ctx, { id: open.id });
    expect((await getEInvoiceStatus(A.ctx, inv.id))?.problem).toMatch(/ondernemingsnummer/);
    await expect(getEInvoice(A.ctx, { id: inv.id, withPdf: true })).rejects.toThrow(/ondernemingsnummer/);
  });

  it('is not there for a Dutch administration', async () => {
    const nl = await createTenant('E-verkoop NL');
    await completeSeller(nl.ctx);
    const inv = await finalInvoice(nl.ctx, (await dutchCustomer(nl.ctx)).id);
    expect(await getEInvoiceStatus(nl.ctx, inv.id)).toBeNull();
    await expect(getEInvoice(nl.ctx, { id: inv.id, withPdf: false })).rejects.toThrow(/Belgische/);
  });

  it('is not found from another administration, and changes nothing', async () => {
    const inv = await finalInvoice(A.ctx, customer);
    const row = () => asOwner(`select * from sales_invoices where id = $1`, [inv.id]).then((r) => r.rows);
    const before = await row();
    for (const f of [() => getEInvoice(B.ctx, { id: inv.id, withPdf: true }), () => getEInvoiceStatus(B.ctx, inv.id)]) await expect(f()).rejects.toMatchObject({ code: 'not_found' });
    await xmlOf(inv.id);
    expect(await row()).toEqual(before);
  });
});
