import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { uploadPurchaseDocument } from '../../src/services/purchases';
import { createSalesInvoiceDraft } from '../../src/services/sales-invoices';
import { listVatCodes, updateVatCode } from '../../src/services/vat-codes';
import { createTenant, vatCodeId } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, dutchCustomer } from '../helpers/sales';

type Tenant = Awaited<ReturnType<typeof createTenant>>;

describe('an archived VAT code (B239)', () => {
  let T: Tenant;
  const archive = async (code: string) => updateVatCode(T.ctx, { id: await vatCodeId(T.administrationId, code), archived: true });

  beforeAll(async () => {
    T = await createTenant('Archief BV');
    await completeSeller(T.ctx);
  });

  it.each(['VGEEN', 'IGEEN'])('the code without VAT %s cannot be archived, and can still be renamed', async (code) => {
    await expect(archive(code)).rejects.toMatchObject({ code: 'validation', message: `Btw-code ${code} is niet te archiveren: de app zet hem zelf op regels zonder btw.` });
    const id = await vatCodeId(T.administrationId, code);
    expect(await updateVatCode(T.ctx, { id, name: 'Zonder btw' })).toMatchObject({ name: 'Zonder btw', archived: false });
  });

  it('a sales line without a code does not get an archived V21', async () => {
    const customer = await dutchCustomer(T.ctx);
    const line = { description: 'Advies', quantityMilli: 1000, unitPriceCents: 10000 };
    const before = await createSalesInvoiceDraft(T.ctx, { contactId: customer.id, invoiceDate: '2026-06-15', lines: [line] });
    expect(before.lines[0]).toMatchObject({ vatCode: 'V21' });
    await archive('V21');
    await expect(createSalesInvoiceDraft(T.ctx, { contactId: customer.id, invoiceDate: '2026-06-15', lines: [line] })).rejects.toMatchObject({ code: 'validation', message: 'Regel 1: kies een btw-code.' });
    // What was chosen before stays, and the code itself can still be given.
    const chosen = await createSalesInvoiceDraft(T.ctx, { contactId: customer.id, invoiceDate: '2026-06-15', lines: [{ ...line, vatCodeId: await vatCodeId(T.administrationId, 'V21') }] });
    expect(chosen.lines[0]).toMatchObject({ vatCode: 'V21' });
  });

  it('a purchase proposal keeps the VAT treatment: archiving a code never moves a document to another one', async () => {
    await archive('I21');
    expect((await listVatCodes(T.ctx)).items.map((c) => c.code)).not.toContain('I21');
    extractorAnswers(answer());
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'factuur.pdf', bytes: pdfBytes() });
    expect(doc.lines).toMatchObject([{ vatCode: 'I21', amountCents: 10000, vatCents: 2100 }]);
  });
});
