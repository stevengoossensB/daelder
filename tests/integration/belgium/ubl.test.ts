import '../../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setExtractor } from '../../../src/lib/extraction';
import { getBelgianVatReport } from '../../../src/services/belgium/reports';
import { DuplicatePurchaseError, bookPurchaseDocument, getPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../../src/services/purchases';
import { getDocument } from '../../../src/services/documents';
import { completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { asOwner, createTenant } from '../../helpers/db';
import { extractorFails, pdfBytes } from '../../helpers/purchases';
import { type UblOptions, ublBytes } from '../../helpers/ubl';

// BE29: an e-invoice becomes a draft without AI. The extractor fails here, so a test that would use it goes red.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
let A: Tenant;
let B: Tenant;
beforeAll(async () => {
  A = await createBelgianTenant('E-factuur A');
  B = await createBelgianTenant('E-factuur B');
  await completeBelgianSeller(A.ctx);
  extractorFails('AI is not used for an e-invoice');
});
afterAll(() => setExtractor(null));

const upload = (o: UblOptions, tenant = A) => uploadPurchaseDocument(tenant.ctx, { filename: 'factuur.xml', bytes: ublBytes(o) });
const entries = async () => (await asOwner<{ n: number }>(`select count(*)::int as n from journal_entries where administration_id = $1`, [A.administrationId])).rows[0]!.n;

describe('an e-invoice', () => {
  it('becomes a draft with its pdf as preview, and only booking makes an entry', async () => {
    const before = await entries();
    const pdf = pdfBytes();
    const doc = await upload({ id: 'U-1', pdf });
    expect(doc).toMatchObject({ status: 'draft', duplicate: false, invoiceNumber: 'U-1', totalCents: 12100, vatCents: 2100, extraction: { status: 'succeeded', model: 'ubl', supplier: { name: 'Drukkerij Voorbeeld BV', enterpriseNumber: '0876543270' } }, warnings: [] });
    expect(await getDocument(A.ctx, doc.documentId!)).toMatchObject({ mimeType: 'application/xml', originalFilename: 'factuur.xml' });
    expect(await getDocument(A.ctx, doc.previewDocumentId!)).toMatchObject({ mimeType: 'application/pdf', originalFilename: 'factuur.pdf' });
    expect(await entries()).toBe(before);

    await updatePurchaseDocumentDraft(A.ctx, { id: doc.id, newSupplier: { companyName: 'Drukkerij Voorbeeld BV', vatId: 'BE0876543270', enterpriseNumber: '0876543270', countryCode: 'BE' } });
    expect(await bookPurchaseDocument(A.ctx, { id: doc.id })).toMatchObject({ status: 'booked', openCents: 12100 });
    expect((await getBelgianVatReport(A.ctx, { year: 2026, quarter: 1 })).grids).toMatchObject({ '82': 10000, '59': 2100 });
  });

  it('the same file gives the same draft, and the same number in another file is a duplicate', async () => {
    const again = await upload({ id: 'U-2' });
    expect(await upload({ id: 'U-2' })).toMatchObject({ id: again.id, duplicate: true });
    const copy = await upload({ id: 'U-1', items: ['Zelfde factuur, ander bestand'] });
    expect(copy.contactName).toBe('Drukkerij Voorbeeld BV');
    expect(copy.warnings.map((w) => w.code)).toContain('duplicate_invoice_number');
    await expect(bookPurchaseDocument(A.ctx, { id: copy.id })).rejects.toBeInstanceOf(DuplicatePurchaseError);
  });

  it('a credit note takes the VAT back in its own grid', async () => {
    const doc = await upload({ id: 'U-3C', creditNote: true });
    expect(doc).toMatchObject({ totalCents: -12100, extraction: { documentType: 'credit_note' } });
    await bookPurchaseDocument(A.ctx, { id: doc.id });
    expect((await getBelgianVatReport(A.ctx, { year: 2026, quarter: 1 })).grids).toMatchObject({ '85': 10000, '63': 2100 });
  });

  it('keeps the notes on the draft: an unclear category and another buyer', async () => {
    const doc = await upload({ id: 'U-4', supplier: { name: 'Beispiel GmbH', vatId: 'DE123456789', enterprise: null, country: 'DE' }, vat: [['K', '0', '100.00', '0.00']], total: '100.00', buyer: { name: 'Iemand Anders NV', vatId: 'BE0876543270' } });
    expect((await getPurchaseDocument(A.ctx, doc.id)).warnings.map((w) => w.code).sort()).toEqual(['check_vat_category', 'other_buyer']);
    expect(doc.lines.map((l) => l.vatCode)).toEqual(['IEUG']);
  });

  it('refuses an own sales invoice, other XML and an external entity, and stores nothing', async () => {
    const count = async () => (await asOwner<{ n: number }>(`select count(*)::int as n from documents where administration_id = $1`, [A.administrationId])).rows[0]!.n;
    const before = await count();
    await expect(upload({ supplier: { vatId: 'BE0999999922', enterprise: '0999999922' } })).rejects.toMatchObject({ code: 'validation', message: expect.stringMatching(/eigen onderneming/) });
    for (const xml of ['<html xmlns="http://www.w3.org/1999/xhtml"><script>1</script></html>', '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>']) {
      await expect(uploadPurchaseDocument(A.ctx, { filename: 'x.xml', bytes: new TextEncoder().encode(xml) })).rejects.toMatchObject({ code: 'validation' });
    }
    expect(await count()).toBe(before);
  });
});

describe('isolation and the Netherlands', () => {
  it('another administration does not see the draft and gets its own', async () => {
    const mine = await upload({ id: 'U-5' });
    await expect(getPurchaseDocument(B.ctx, mine.id)).rejects.toMatchObject({ code: 'not_found' });
    const theirs = await upload({ id: 'U-5' }, B);
    expect(theirs).toMatchObject({ duplicate: false });
    expect(theirs.id).not.toBe(mine.id);
  });

  it('a Dutch administration reads an e-invoice in its own way (fase 17), without Belgian VAT to deduct', async () => {
    const nl = await createTenant('E-factuur NL');
    const doc = await uploadPurchaseDocument(nl.ctx, { filename: 'factuur.xml', bytes: ublBytes() });
    expect(doc).toMatchObject({ extraction: { model: 'daelder-ubl', totalCents: 12100 }, lines: [{ vatCode: 'IGEEN', amountCents: 12100 }] });
    expect(doc.warnings.map((w) => w.code)).toContain('foreign_vat');
  });
});

